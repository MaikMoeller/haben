import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

// Der Rechenweg vor #3820: Der Anzahlungsplan verteilte Zahlungen ohne den Mix nach Verrechnungen. Nur für Altfälle an.
const alt = vi.hoisted(() => ({ an: false }));
vi.mock("../rechnungen/verrechnung-steuermix.ts", async (original) => {
  const modul = await original<typeof import("../rechnungen/verrechnung-steuermix.ts")>();
  return {
    ...modul,
    mixNachVerrechnungen: (...args: Parameters<typeof modul.mixNachVerrechnungen>) =>
      alt.an && new Error().stack!.includes("advance-payments.ts") ? Promise.resolve(new Map()) : modul.mixNachVerrechnungen(...args),
  };
});

/*
 * Vorgang gegen Buchung bei Rechnungen mit Verrechnung (#3820): die gebuchte Steuerumbuchung gegen den Anzahlungsplan.
 * Rechnung 1.000,00 € zu 19 % und 100,00 € zu 7 %, die 7-%-Position (ganz oder halb) kommt per Korrektur zurück und wird
 * verrechnet.
 */
describe.skipIf(!testDatabaseUrl)("Vorgang gegen Buchung: Steuerumbuchung verrechneter Rechnungen (Postgres)", () => {
  let umbuchung: typeof import("./abgleich-steuerumbuchung.ts");
  let db: typeof import("../../db/index.ts").db;
  let invoices: typeof import("../rechnungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let umsaetze = 0;
  let contactId = "";

  beforeAll(async () => {
    sql = await setupTestDb();
    umbuchung = await import("./abgleich-steuerumbuchung.ts");
    ({ db } = await import("../../db/index.ts"));
    invoices = await import("../rechnungen/index.ts");
    bank = await import("../bank/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    alt.an = false;
    await leeren(sql)`truncate seals, audit_log, company, invoice_settlements, invoices, invoice_number_counters, contacts,
      journal_entries, write_offs, allocations, bank_transactions, bank_imports, bank_accounts cascade`;
  }, 60_000);

  interface Aufbau {
    kontenrahmen?: "SKR03" | "SKR04";
    versteuerung?: "ist" | "soll";
    jahr?: number;
    /** Ohne Leistungsdatum: Rechnung mit normalen Buchungen, der Plan ergänzt nur die gehaltene Steuer */
    leistung?: boolean;
    /** Abschlagsrechnung als Anzahlung vor der Leistung */
    abschlag?: boolean;
    /** Netto der zurückgenommenen 7-%-Position */
    zurueck?: number;
  }

  async function rechnung({ kontenrahmen = "SKR03", versteuerung = "ist", jahr = 2026, leistung = true, abschlag = false }: Aufbau = {}): Promise<string> {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
        versteuerung, kontenrahmen)
      values (1, 'Erika Mustermann', 'Lindenstraße 12', '10969', 'Berlin', 'rechnung@mustermann.example', '+49 30 1234567',
              '13/345/67890', 'DE123456789', 'BE', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    const { createContact } = await import("../stammdaten/index.ts");
    const contact = await createContact(actor, {
      kundennummer: "",
      name: "Musterkunde GmbH",
      strasse: "Marktplatz 3",
      plz: "93047",
      ort: "Regensburg",
      land: "DE",
      email: "k@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const tag = leistung && !abschlag ? `${jahr}-01-10` : null;
    contactId = contact.id;
    const entwurf = await invoices.createDraft(actor, {
      ...(abschlag ? { variant: "abschlag" as const, advanceType: "anzahlung" as const } : {}),
      contactId,
      issueDate: `${jahr}-01-10`,
      serviceFrom: tag,
      serviceTo: tag,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [
        { description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 },
        { description: "Buch", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 700 },
      ],
    });
    return (await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand)).id;
  }

  async function schlussrechnung(abschlagId: string) {
    const entwurf = await invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-04-20",
      serviceFrom: "2026-04-20",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      variant: "schluss",
      deducts: [abschlagId],
      lines: [{ description: "Gesamtleistung", quantity: 1000, unit: "Psch.", unitPrice: 300_000, taxRate: 1900 }],
    });
    return (await invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand)).id;
  }

  /** Korrektur der 7-%-Position und Verrechnung; liefert die Zeile der Verrechnung an der Rechnung */
  async function verrechnen(invoiceId: string, { jahr = 2026, zurueck = 10_000 }: Aufbau = {}, betrag = Math.round(zurueck * 1.07)) {
    const korrektur = await invoices.createCorrection(actor, invoiceId, `${jahr}-02-10`);
    const { draftInputOf } = await import("../rechnungen/external-reference.ts");
    const geladen = (await invoices.getInvoice(korrektur.id))!;
    const eingabe = draftInputOf(geladen.invoice, geladen.lines);
    const buch = eingabe.lines.find((z) => z.taxRate === 700)!;
    await invoices.updateDraft(actor, korrektur.id, { ...eingabe, lines: [{ ...buch, unitPrice: -zurueck }] });
    const final = await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    const { settleInvoices } = await import("../rechnungen/verrechnung.ts");
    const { ids } = await settleInvoices(actor, {
      invoiceId,
      counterInvoiceId: final.id,
      amount: betrag,
      date: `${jahr}-02-11`,
      note: "Verrechnung",
    });
    return ids[0]!;
  }

  async function zahlen(invoiceId: string, betrag: number, datum = "2026-03-05", skonto = false): Promise<string> {
    const n = ++umsaetze;
    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', 'DE89370400440532013000', 'geschaeft')
      on conflict do nothing returning id`;
    const kontoId = konto?.id ?? (await sql`select id from bank_accounts limit 1`)[0]!.id;
    const [import_] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${kontoId}, 'konto.csv', ${String(n).padStart(64, "a")}, 'swan', 1, 0) returning id`;
    const [umsatz] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, dedup_hash)
      values (${kontoId}, ${import_!.id}, ${datum}, ${betrag}, 'Musterkunde GmbH', ${`h${n}`}) returning id`;
    const transactionId = umsatz!.id as string;
    if (skonto) await bank.allocateWithRest(actor, { transactionId, target: { kind: "invoice", invoiceId }, rest: "skonto" });
    else await bank.allocate(actor, { kind: "invoice", transactionId, invoiceId, amount: betrag });
    return transactionId;
  }

  const befunde = async (year = 2026) =>
    (await umbuchung.verrechneteSteuerumbuchungen(year, db))
      .map((z) => ({ zeitraum: z.zeitraum, posten: z.posten.replace(/\d{4}-\d{3}/, "Nr"), journal: z.journal, vorgang: z.vorgang }))
      .sort((a, b) => `${a.zeitraum}${a.posten}`.localeCompare(`${b.zeitraum}${b.posten}`));

  const befund = (satz: number, journal: number, gerechnet: number, zeitraum = "2026-03") => ({
    zeitraum,
    posten: `Rechnung Nr: Umsatzsteuer ${satz} % aus der Steuerumbuchung`,
    journal,
    vorgang: gerechnet,
  });

  it("nennt den Altfall bei Ist (SKR03) mit beiden Sätzen, auch im Abgleich des Jahres", { timeout: 60_000 }, async () => {
    const id = await rechnung();
    await verrechnen(id);
    alt.an = true;
    await zahlen(id, 119_000);
    alt.an = false;
    expect(await befunde()).toEqual([befund(19, 17_433, 19_000), befund(7, 642, 0)]);

    const { abgleichJahr, abweichungen } = await import("./abgleich.ts");
    const { zeilen } = await abgleichJahr(2026, "2026-12-23", undefined, new Map());
    const schluessel = abweichungen(zeilen)
      .map((z) => z.schluessel)
      .filter((s) => s?.includes(":ust:"));
    expect(schluessel.sort()).toEqual([`rechnung:${id}:ust:2026-03:1900`, `rechnung:${id}:ust:2026-03:700`].sort());
  });

  it("nennt den Altfall bei Soll (SKR04) mit Skonto auf den Rest", { timeout: 60_000 }, async () => {
    const id = await rechnung({ kontenrahmen: "SKR04", versteuerung: "soll" });
    await verrechnen(id);
    alt.an = true;
    await zahlen(id, 116_620, "2026-03-05", true);
    alt.an = false;
    expect(await befunde()).toEqual([befund(19, -348, -380), befund(7, -13, 0)]);
  });

  it("nennt den Altfall im Jahr der Zahlung, nicht im Jahr der Verrechnung", { timeout: 60_000 }, async () => {
    const id = await rechnung({ jahr: 2025 });
    await verrechnen(id, { jahr: 2025 });
    alt.an = true;
    await zahlen(id, 119_000);
    alt.an = false;
    expect(await befunde(2025)).toEqual([]);
    expect(await befunde(2026)).toEqual([befund(19, 17_433, 19_000), befund(7, 642, 0)]);
  });

  for (const kontenrahmen of ["SKR03", "SKR04"] as const)
    for (const versteuerung of ["ist", "soll"] as const)
      it(`meldet richtig Gebuchtes nicht (${kontenrahmen}, ${versteuerung})`, { timeout: 60_000 }, async () => {
        const id = await rechnung({ kontenrahmen, versteuerung });
        await verrechnen(id);
        await zahlen(id, 116_620, "2026-03-05", true);
        const umsatzsteuer = await sql`select 1 from journal_lines where account = ${ACCOUNTS[kontenrahmen].ust[1900]}`;
        expect(umsatzsteuer.length).toBeGreaterThan(0);
        expect(await befunde()).toEqual([]);
      });

  for (const versteuerung of ["ist", "soll"] as const) {
    it(`meldet Teilzahlung vor und nach einer Teil-Korrektur nicht (${versteuerung})`, { timeout: 60_000 }, async () => {
      const id = await rechnung({ versteuerung });
      await zahlen(id, 60_000, "2026-01-20");
      await verrechnen(id, { zurueck: 5_000 });
      await zahlen(id, 64_350);
      expect(await befunde()).toEqual([]);
    });

    it(`meldet aufgehobene Verrechnung und Zahlung nicht (${versteuerung})`, { timeout: 60_000 }, async () => {
      const id = await rechnung({ versteuerung });
      const zeile = await verrechnen(id);
      await zahlen(id, 50_000);
      const { reverseInvoiceSettlement } = await import("../rechnungen/verrechnung.ts");
      await reverseInvoiceSettlement(actor, zeile, "2026-04-01");
      await zahlen(id, 40_000, "2026-04-02");
      const [zuordnung] = await sql`select id from allocations where invoice_id = ${id} and amount = 50000`;
      await bank.reverseAllocation(actor, zuordnung!.id as string, "2026-05-10");
      expect(await befunde()).toEqual([]);
    });

    // Gehaltene Steuer (§ 17 UStG): mehr bezahlt, als nach der Korrektur geschuldet ist
    it(`meldet die bis zur Rückzahlung gehaltene Steuer ohne Leistungsdatum nicht (${versteuerung})`, { timeout: 60_000 }, async () => {
      const id = await rechnung({ versteuerung, leistung: false });
      await zahlen(id, 125_000, "2026-01-20");
      await verrechnen(id, {}, 4_700);
      expect(await befunde()).toEqual([]);
    });
  }

  it("meldet nach einem Wechsel des Kontenrahmens zum Jahresbeginn nichts Richtiges", { timeout: 60_000 }, async () => {
    const id = await rechnung({ jahr: 2025 });
    await verrechnen(id, { jahr: 2025 });
    await zahlen(id, 60_000, "2025-03-05");
    await sql`update company set kontenrahmen = 'SKR04'`;
    await zahlen(id, 59_000);
    expect(await befunde(2025)).toEqual([]);
    expect(await befunde(2026)).toEqual([]);
  });

  for (const versteuerung of ["ist", "soll"] as const) {
    it(`meldet Abschlag, Schlussrechnung und deren Storno nicht (${versteuerung})`, { timeout: 60_000 }, async () => {
      const id = await rechnung({ versteuerung, abschlag: true });
      await verrechnen(id);
      await zahlen(id, 119_000);
      expect(await befunde()).toEqual([]);
      const schluss = await schlussrechnung(id);
      expect(await befunde()).toEqual([]);
      await invoices.cancelInvoice(actor, schluss, "2026-05-02");
      expect(await befunde()).toEqual([]);
    });

    it(`meldet das Storno nach aufgehobener Verrechnung nicht (${versteuerung})`, { timeout: 60_000 }, async () => {
      const id = await rechnung({ versteuerung });
      const zeile = await verrechnen(id);
      await zahlen(id, 50_000);
      const { reverseInvoiceSettlement } = await import("../rechnungen/verrechnung.ts");
      await reverseInvoiceSettlement(actor, zeile, "2026-04-01");
      await invoices.cancelInvoice(actor, id, "2026-04-03");
      expect(await befunde()).toEqual([]);
    });
  }

  it("nennt den Altfall einer Abschlagsrechnung", { timeout: 60_000 }, async () => {
    const id = await rechnung({ abschlag: true });
    await verrechnen(id);
    alt.an = true;
    await zahlen(id, 119_000);
    alt.an = false;
    expect(await befunde()).toEqual([befund(19, 17_433, 19_000), befund(7, 642, 0)]);
  });
});
