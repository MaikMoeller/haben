import { positionNumbers, priceBundles } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Wiederkehrende Rechnungen zusammenfassen (#2462, Postgres)", () => {
  let recurring: typeof import("./recurring.ts");
  let attachments: typeof import("./recurring-attachments.ts");
  let drafts: typeof import("./invoice-drafts.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    recurring = await import("./recurring.ts");
    attachments = await import("./recurring-attachments.ts");
    drafts = await import("./invoice-drafts.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const kunde = (kundennummer: string, name: string) =>
    contacts.createContact(actor, {
      kundennummer,
      name,
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "rechnung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = (await kunde("10001", "Nordwerk Software GmbH")).id;
  });

  const line = (description: string, unitPrice: number) => ({ description, quantity: 1000, unit: "Psch." as const, unitPrice, taxRate: 1900 as const });

  const monatlich = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}) => ({
    name: "A Wartung",
    active: true,
    contactId,
    format: "zugferd" as const,
    paymentTermDays: 14,
    note: "Vielen Dank.",
    taxTreatment: "regulaer" as const,
    exemptionReason: "",
    lines: [line("Wartung {monat}", 50_000)],
    recurrence: "P1M",
    nextDate: "2026-12-01",
    endDate: null,
    servicePeriod: "laufend" as const,
    mode: "entwurf" as const,
    ...overrides,
  });
  /** Jahresvorlage, deren Zeitraum wie der Monat im Dezember endet */
  const jaehrlich = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}) =>
    monatlich({ name: "B Domain", recurrence: "P1Y", servicePeriod: "bis", lines: [line("Domain {jahr}", 12_000)], ...overrides });

  const run = (today = "2026-12-01") => recurring.runDueRecurring(today, kleinunternehmerStand);
  const rechnungen = async () => [
    ...(await sql`select id, status, number, service_from::text as von, service_to::text as bis, gross, note, recurring_id from invoices order by created_at, id`),
  ];
  const positionen = async () => [...(await sql`select description, detail from invoice_lines order by position`)].map((r) => ({ ...r }));
  const vorlagen = async () =>
    [...(await sql`select name, next_date::text as termin, last_error as fehler from recurring_invoices order by name`)].map((r) => ({ ...r }));

  it("legt für Vorlagen desselben Kunden am selben Termin eine Rechnung an, jede Position mit ihrem Zeitraum", async () => {
    await recurring.createRecurring(actor, monatlich());
    await recurring.createRecurring(actor, jaehrlich());
    expect(await run()).toMatchObject({ created: 1, errors: [] });
    const [rechnung, ...rest] = await rechnungen();
    expect(rest).toEqual([]);
    expect(rechnung).toMatchObject({ status: "draft", von: "2026-01-01", bis: "2026-12-31", note: "Vielen Dank." });
    expect(Number(rechnung!.gross)).toBe(73_780);
    expect(await positionen()).toEqual([
      { description: "Wartung Dezember", detail: "Leistungszeitraum: 01.–31.12.2026" },
      { description: "Domain 2026", detail: "Leistungszeitraum: 01.01.–31.12.2026" },
    ]);
    expect(await vorlagen()).toEqual([
      { name: "A Wartung", termin: "2027-01-01", fehler: null },
      { name: "B Domain", termin: "2027-12-01", fehler: null },
    ]);
  });

  it("fasst Zeiträume ab Rechnungsdatum zusammen, wenn sie im selben Monat enden (#4581)", async () => {
    const ab = { servicePeriod: "ab" as const, nextDate: "2026-12-15" };
    await recurring.createRecurring(actor, monatlich(ab));
    await recurring.createRecurring(actor, monatlich({ ...ab, name: "B Hosting", lines: [line("Hosting", 1_000)] }));
    await recurring.createRecurring(actor, jaehrlich(ab));
    expect((await run("2026-12-15")).created).toBe(2);
    expect((await rechnungen()).map(({ von, bis }) => [von, bis]).sort()).toEqual([
      ["2026-12-15", "2027-01-14"],
      ["2026-12-15", "2027-12-14"],
    ]);
  });

  it("fasst Zeiträume bis zum Vortag nach dem Monat ihres Endes zusammen, am Monatsersten also nach dem Vormonat (#4633)", async () => {
    await recurring.createRecurring(actor, monatlich({ servicePeriod: "vortag" }));
    await recurring.createRecurring(actor, jaehrlich({ servicePeriod: "vortag" }));
    await recurring.createRecurring(actor, monatlich({ name: "C Hosting", servicePeriod: "laufend", lines: [line("Hosting", 1_000)] }));
    expect((await run()).created).toBe(2);
    expect((await rechnungen()).map(({ von, bis }) => [von, bis]).sort()).toEqual([
      ["2025-12-01", "2026-11-30"],
      ["2026-12-01", "2026-12-31"],
    ]);
  });

  it("lässt eine einzelne Vorlage wie bisher, ohne Zeitraum an der Position", async () => {
    await recurring.createRecurring(actor, monatlich());
    await run();
    expect(await positionen()).toEqual([{ description: "Wartung Dezember", detail: "" }]);
  });

  it.each([
    ["Zahlungsart oder Zahlungsziel", { paymentTermDays: 30 }],
    ["E-Rechnungsformat", { format: "xrechnung-cii" as const }],
    [
      "Umsatzsteuer",
      { taxTreatment: "steuerfrei" as const, exemptionReason: "Steuerfrei nach § 4 Nr. 12 UStG", lines: [{ ...line("Miete", 100), taxRate: 0 as const }] },
    ],
    ["Netto oder Brutto", { priceMode: "brutto" as const }],
    ["Monat, in dem die Leistung endet", { servicePeriod: "laufend" as const }],
    ["Referenznummern", { contractReference: "RV-2" }],
  ])("fasst bei anderem Wert nicht zusammen: %s", async (_was, anders) => {
    await recurring.createRecurring(actor, monatlich());
    await recurring.createRecurring(actor, jaehrlich(anders));
    expect((await run()).created).toBe(2);
  });

  it("behält auf der gemeinsamen Rechnung die Referenzen, die alle Vorlagen tragen (#688)", async () => {
    const referenzen = { buyerOrderReference: "B-RAHMEN", contractReference: "RV-1" };
    await recurring.createRecurring(actor, monatlich(referenzen));
    await recurring.createRecurring(actor, jaehrlich(referenzen));
    expect((await run()).created).toBe(1);
    expect([...(await sql`select buyer_order_reference, contract_reference from invoices`)]).toEqual([
      { buyer_order_reference: "B-RAHMEN", contract_reference: "RV-1" },
    ]);
  });

  it("fasst verschiedene Kunden und verschiedene Termine nicht zusammen", async () => {
    const anderer = await kunde("10002", "Südwerk GmbH");
    await recurring.createRecurring(actor, monatlich());
    await recurring.createRecurring(actor, jaehrlich({ contactId: anderer.id }));
    await recurring.createRecurring(actor, jaehrlich({ name: "C Lizenz", nextDate: "2026-12-02" }));
    expect((await run("2026-12-02")).created).toBe(3);
  });

  it("bleibt Entwurf, sobald eine der Vorlagen Entwurf anlegt", async () => {
    await recurring.createRecurring(actor, monatlich({ mode: "festschreiben" }));
    await recurring.createRecurring(actor, jaehrlich());
    expect(await run()).toMatchObject({ created: 1, finalized: 0 });
    expect(await rechnungen()).toEqual([expect.objectContaining({ status: "draft", number: null })]);
  });

  it("schreibt fest und vergibt eine Nummer, wenn alle festschreiben", async () => {
    await recurring.createRecurring(actor, monatlich({ mode: "festschreiben" }));
    await recurring.createRecurring(actor, jaehrlich({ mode: "festschreiben" }));
    expect(await run()).toMatchObject({ created: 1, finalized: 1, mailed: 0, errors: [] });
    expect(await rechnungen()).toEqual([expect.objectContaining({ status: "final", number: "2026-001" })]);
    expect((await run()).created).toBe(0);
  });

  it("versendet nur, wenn alle Vorlagen versenden", async () => {
    await recurring.createRecurring(actor, monatlich({ mode: "festschreiben", sendByMail: true }));
    await recurring.createRecurring(actor, jaehrlich({ mode: "festschreiben" }));
    const result = await run();
    expect(result).toMatchObject({ finalized: 1, mailed: 0 });
    // Wer sich auf den Versand verlässt, erfährt, dass er ausbleibt; die andere Vorlage wollte keinen
    expect(result.errors).toEqual([expect.stringMatching(/^A Wartung: .*E-Mail nicht gesendet/)]);
    expect((await vorlagen()).map((v) => v.fehler)).toEqual([expect.stringContaining("E-Mail nicht gesendet"), null]);
  });

  it("legt beim zweiten Lauf nichts doppelt an, auch wenn die weitere Vorlage zurückgestellt wurde", async () => {
    await recurring.createRecurring(actor, monatlich());
    await recurring.createRecurring(actor, jaehrlich());
    await run();
    // So bliebe sie stehen, wenn der Lauf vor ihrem nächsten Termin abbräche
    await sql`update recurring_invoices set next_date = '2026-12-01' where name = 'B Domain'`;
    expect(await run()).toMatchObject({ created: 0, errors: [] });
    expect(await rechnungen()).toHaveLength(1);
    expect((await vorlagen())[1]).toMatchObject({ termin: "2027-12-01" });
  });

  it("zwei gleichzeitige Läufe legen die gemeinsame Rechnung nur einmal an", async () => {
    await recurring.createRecurring(actor, monatlich());
    await recurring.createRecurring(actor, jaehrlich());
    const results = await Promise.all([run(), run()]);
    expect(results.flatMap((r) => r.errors)).toEqual([]);
    expect(await rechnungen()).toHaveLength(1);
    expect(await positionen()).toHaveLength(2);
  });

  it("holt verpasste Termine nach und fasst nur den gemeinsamen zusammen", async () => {
    await recurring.createRecurring(actor, monatlich({ nextDate: "2026-11-01" }));
    await recurring.createRecurring(actor, jaehrlich());
    expect((await run()).created).toBe(2);
    expect((await sql`select count(*)::int as n from invoice_lines group by invoice_id order by n`).map((r) => r.n)).toEqual([1, 2]);
  });

  it("legt frühere Termine der weiteren Vorlage zuerst an: Anhang der nächsten Rechnung und Nummern folgen den Terminen", async () => {
    const wochen = { recurrence: "P1W", servicePeriod: "keiner" as const, mode: "festschreiben" as const };
    await recurring.createRecurring(actor, monatlich({ nextDate: "2026-01-01", servicePeriod: "keiner", mode: "festschreiben" }));
    const b = await recurring.createRecurring(actor, monatlich({ name: "B Woche", nextDate: "2026-01-04", ...wochen }));
    // Teilt mit B den 11.1., nicht aber den 1.2. mit A
    await recurring.createRecurring(actor, monatlich({ name: "C Woche", nextDate: "2026-01-11", endDate: "2026-01-11", ...wochen }));
    await attachments.addNextInvoiceAttachment(actor, b.id, { filename: "nachweis.pdf", bytes: Buffer.from("%PDF-1.4\nN\n%%EOF") });
    expect(await run("2026-02-01")).toMatchObject({ created: 6, finalized: 6, errors: [] });
    const rows = await sql`select number, issue_date::text as datum, (select count(*)::int from invoice_lines l where l.invoice_id = i.id) as positionen,
      (select count(*)::int from invoice_attachments a where a.invoice_id = i.id) as anhaenge from invoices i order by number`;
    expect(rows.map((r) => [r.number, r.datum, r.positionen, r.anhaenge])).toEqual([
      ["2026-001", "2026-01-01", 1, 0],
      ["2026-002", "2026-01-04", 1, 1],
      ["2026-003", "2026-01-11", 2, 0],
      ["2026-004", "2026-01-18", 1, 0],
      ["2026-005", "2026-01-25", 1, 0],
      ["2026-006", "2026-02-01", 2, 0],
    ]);
  });

  it("nimmt die Anhänge aller Vorlagen mit, dieselbe Datei nur einmal", async () => {
    const a = await recurring.createRecurring(actor, monatlich());
    const b = await recurring.createRecurring(actor, jaehrlich());
    const pdf = (filename: string, text: string) => ({ filename, mimeType: "application/pdf", bytes: Buffer.from(`%PDF-1.4\n${text}\n%%EOF`) });
    await attachments.addRecurringAttachment(actor, a.id, pdf("agb.pdf", "AGB"));
    await attachments.addRecurringAttachment(actor, b.id, pdf("agb.pdf", "AGB"));
    await attachments.addNextInvoiceAttachment(actor, b.id, pdf("nachweis.pdf", "Nachweis"));
    await run();
    expect((await sql`select filename from invoice_attachments order by filename`).map((r) => r.filename)).toEqual(["agb.pdf", "nachweis.pdf"]);
    expect(await attachments.listRecurringAttachments(b.id)).toHaveLength(1);
  });

  it("zeigt die Rechnung an jeder beteiligten Vorlage und löscht keine davon", async () => {
    await recurring.createRecurring(actor, monatlich());
    const b = await recurring.createRecurring(actor, jaehrlich());
    await run();
    const [rechnung] = await rechnungen();
    expect((await recurring.getRecurring(b.id))!.invoices).toEqual([expect.objectContaining({ id: rechnung!.id, recurringDate: "2026-12-01" })]);
    await expect(recurring.deleteRecurring(actor, b.id)).rejects.toThrow("Deaktiviere");
    expect(await recurring.invoiceIdsMergedFrom(b.id)).toEqual([rechnung!.id]);
    // Ohne den Entwurf ist sie wieder unbenutzt
    await drafts.deleteDraft(actor, rechnung!.id as string);
    expect(await recurring.deleteRecurring(actor, b.id)).toBe(true);
  });

  it("lässt bei einem Fehler alle beteiligten Termine fällig und nennt ihn an jeder Vorlage", async () => {
    await recurring.createRecurring(actor, monatlich({ paymentMethod: "lastschrift" }));
    await recurring.createRecurring(actor, jaehrlich({ paymentMethod: "lastschrift" }));
    const result = await run();
    expect(result.created).toBe(0);
    expect(await vorlagen()).toEqual([
      { name: "A Wartung", termin: "2026-12-01", fehler: expect.stringContaining("Lastschriftmandat") },
      { name: "B Domain", termin: "2026-12-01", fehler: expect.stringContaining("Lastschriftmandat") },
    ]);
  });

  it("legt für die übrigen Vorlagen weiter an, wenn eine die gemeinsame Rechnung scheitern lässt", async () => {
    const kaputt = await recurring.createRecurring(actor, monatlich({ nextDate: "2026-11-01" }));
    // Betrag jenseits von bigint: das Anlegen scheitert in Postgres
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '100000000000000000000') where id = ${kaputt.id}`;
    await recurring.createRecurring(actor, monatlich({ name: "B Domain", nextDate: "2026-11-01" }));
    const result = await run();
    expect(result.created).toBe(2);
    expect(result.errors).toEqual([expect.stringMatching(/^A Wartung: Interner Fehler/)]);
    expect(await vorlagen()).toEqual([
      { name: "A Wartung", termin: "2026-11-01", fehler: expect.stringContaining("Interner Fehler") },
      { name: "B Domain", termin: "2027-01-01", fehler: null },
    ]);
  });

  it("nimmt eine weitere Vorlage nicht mit, deren früherer Termin scheitert, und meldet ihn einmal", async () => {
    await recurring.createRecurring(actor, monatlich({ nextDate: "2026-10-01", recurrence: "P2M", servicePeriod: "keiner" }));
    const kaputt = await recurring.createRecurring(actor, monatlich({ name: "B Domain", nextDate: "2026-11-01", servicePeriod: "keiner" }));
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '100000000000000000000') where id = ${kaputt.id}`;
    const result = await run();
    expect(result.created).toBe(2);
    expect(result.errors).toEqual([expect.stringMatching(/^B Domain: Interner Fehler/)]);
    expect((await vorlagen()).map((v) => v.termin)).toEqual(["2027-02-01", "2026-11-01"]);
  });

  it("zwei gleichzeitige Läufe legen auch getrennt nichts doppelt an, wenn die gemeinsame Rechnung scheitert", async () => {
    const kaputt = await recurring.createRecurring(actor, monatlich());
    await sql`update recurring_invoices set lines = jsonb_set(lines, '{0,unitPrice}', '100000000000000000000') where id = ${kaputt.id}`;
    await recurring.createRecurring(actor, monatlich({ name: "B Domain" }));
    await recurring.createRecurring(actor, monatlich({ name: "C Lizenz" }));
    const laeufe = await Promise.all([run(), run()]);
    expect(laeufe.reduce((n, lauf) => n + lauf.created, 0)).toBe(2);
    expect((await sql`select recurring_date::text as termin from invoices`).map((r) => r.termin)).toEqual(["2026-12-01", "2026-12-01"]);
    expect((await vorlagen()).map((v) => v.termin)).toEqual(["2026-12-01", "2027-01-01", "2027-01-01"]);
  });

  it("legt getrennte Rechnungen an, wenn die Anhänge nicht an eine passen", async () => {
    const a = await recurring.createRecurring(actor, monatlich());
    const b = await recurring.createRecurring(actor, jaehrlich());
    for (let i = 0; i < 6; i++) {
      for (const { id } of [a, b]) {
        const bytes = Buffer.from(`%PDF-1.4\n${id} ${i}\n%%EOF`);
        await attachments.addRecurringAttachment(actor, id, { filename: `${i}.pdf`, bytes });
      }
    }
    expect(await run()).toMatchObject({ created: 2, errors: [] });
    expect((await sql`select count(*)::int as n from invoice_attachments group by invoice_id`).map((r) => r.n)).toEqual([6, 6]);
  });

  it("lässt bei gescheitertem Festschreiben einen Entwurf stehen und meldet es an jeder Vorlage", async () => {
    await recurring.createRecurring(actor, monatlich({ mode: "festschreiben" }));
    await recurring.createRecurring(actor, jaehrlich({ mode: "festschreiben" }));
    await sql`update company set iban = ''`;
    expect(await run()).toMatchObject({ created: 1, finalized: 0 });
    for (const vorlage of await vorlagen()) expect(vorlage.fehler).toContain("Festschreiben fehlgeschlagen");
    expect(await rechnungen()).toHaveLength(1);
  });
});

describe("Schlüssel der gemeinsamen Rechnung (#2462)", () => {
  it.each(["contactPersonId", "letterheadProfileId", "exemptionReason", "taxDetails"])("anderer Wert, andere Rechnung: %s", async (feld) => {
    const { zusammenSchluessel } = await import("./recurring-merge.ts");
    const schluessel = (extra: object) =>
      zusammenSchluessel({ rechnung: { issueDate: "2026-12-01", ...extra } } as unknown as Parameters<typeof zusammenSchluessel>[0]);
    expect(schluessel({ [feld]: "a" })).toBe(schluessel({ [feld]: "a" }));
    expect(schluessel({ [feld]: "a" })).not.toBe(schluessel({ [feld]: "b" }));
  });
});

describe("Gliederung der gemeinsamen Rechnung (#2462)", () => {
  type Rechnung = ReturnType<typeof import("./recurring-invoice-for-date.ts").invoiceForDate>;
  type Position = Partial<Rechnung["lines"][number]>;
  const gemeinsam = async (...vorlagen: Position[][]) => {
    const { zusammenfassen } = await import("./recurring-merge.ts");
    const teil = (lines: Position[]) => ({
      vorlage: {},
      rechnung: { language: "de", issueDate: "2026-12-01", serviceFrom: null, serviceTo: null, intro: "", note: "", groupedNumbering: true, lines },
    });
    return zusammenfassen(vorlagen.map(teil) as unknown as Parameters<typeof zusammenfassen>[0]).lines;
  };
  const position = (extra: Position = {}): Position => ({ description: "Wartung", detail: "", unitPrice: 10_000, taxRate: 1900, ...extra });

  it("Positionen ohne Überschrift rutschen nicht unter die der Vorlage davor", async () => {
    const lines = await gemeinsam([position({ heading: "Hosting" }), position()], [position()]);
    expect(positionNumbers(lines, true)).toEqual(["1.1", "1.2", "2"]);
  });

  it("Positionen ohne Preis bilden in der E-Rechnung je Vorlage ihr eigenes Paket", async () => {
    const lines = await gemeinsam([position({ hidePrice: true }), position({ hidePrice: true })], [position({ hidePrice: true })]);
    expect(priceBundles(lines, (line) => line.hidePrice).map((paket) => paket.lines)).toEqual([[0, 1], [2]]);
  });

  it("setzt keine Zwischensumme, wo die Gruppe davor schon geschlossen ist oder kein Paket zusammenliefe", async () => {
    const zwischensummen = async (...vorlagen: Position[][]) => (await gemeinsam(...vorlagen)).map((line) => Boolean(line.subtotalAfter));
    expect(await zwischensummen([position({ heading: "Hosting" })], [position()], [position()])).toEqual([true, false, false]);
    expect(await zwischensummen([position({ hidePrice: true })], [position()])).toEqual([false, false]);
  });
});
