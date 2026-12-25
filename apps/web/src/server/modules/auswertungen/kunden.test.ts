import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

function dkbCsv(rows: string[][]) {
  const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
  const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
  return new TextEncoder().encode(`${header + columns + rows.map((r) => r.map((c) => `"${c}"`).join(";")).join("\n")}\n`);
}
const row = (date: string, purpose: string, amount: string) => [
  date,
  date,
  "Gebucht",
  "Nordwerk",
  "Testfirma",
  purpose,
  "Eingang",
  "DE02100100100006820101",
  amount,
  "",
  "",
  "",
];

describe.skipIf(!testDatabaseUrl)("Auswertungen › Kunden (Postgres)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let dunning: typeof import("../rechnungen/dunning.ts");
  let kunden: typeof import("./kunden.ts");
  let kundenExport: typeof import("./kunden-export.ts");
  const actor = "test-user";
  const heute = "2026-12-31";
  const jahr2026 = { von: "2026-01-01", bis: "2026-12-31" };
  let a: string;
  let b: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
    dunning = await import("../rechnungen/dunning.ts");
    kunden = await import("./kunden.ts");
    kundenExport = await import("./kunden-export.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const neuerKontakt = async (kundennummer: string, name: string) =>
    (
      await contacts.createContact(actor, {
        kundennummer,
        name,
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate allocations, write_offs, dunnings, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    a = await neuerKontakt("10001", "Nordwerk Software GmbH");
    b = await neuerKontakt("10002", "Bergmann KG");
  });

  /** Mit `ersetzt` eine Ersatzrechnung; beide Belege nennen dann dieselbe Leistung (`leistung`) */
  async function rechnung(
    contactId: string,
    net: number,
    issueDate: string,
    { leistung = null, ersetzt }: { leistung?: string | null; ersetzt?: string } = {},
  ) {
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: leistung,
      serviceTo: null,
      ...(ersetzt ? { replacesInvoiceId: ersetzt } : {}),
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: net, taxRate: 1900 as const }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  async function zahle(invoiceId: string, amount: number, date: string) {
    const label = `Zahlung ${invoiceId.slice(0, 8)} ${date}`;
    const euros = (amount / 100).toFixed(2).replace(".", ",");
    const [tag, monat, jahr] = date.split("-").reverse() as [string, string, string];
    await bank.importStatement(actor, { bytes: dkbCsv([row(`${tag}.${monat}.${jahr.slice(2)}`, label, euros)]), filename: `${label}.csv` }, null);
    const [tx] = await sql`select id from bank_transactions where purpose = ${label}`;
    await bank.allocate(actor, { kind: "invoice", transactionId: tx!.id, invoiceId, amount });
  }

  const mahne = (invoiceId: string, level: 1 | 2, heuteTag: string, dueDate: string) =>
    dunning.createDunning(actor, { invoiceId, level, dueDate, fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" }, heuteTag);

  it("Bei gleich datiertem Ersatz gilt die Fälligkeit des Originals", async () => {
    const original = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const ersatz = "00000000-0000-4000-8000-000000000001";
    await sql`insert into invoices (id, status, number, locked_at, issue_date, due_date) values (${original}, 'final', 'R1', now(), '2026-03-01', '2026-03-16')`;
    await sql`insert into invoices (id, status, number, locked_at, issue_date, due_date, replaces_invoice_id)
      values (${ersatz}, 'final', 'R2', now(), '2026-03-01', '2026-04-30', ${original})`;
    expect((await invoices.invoicePaymentDates([ersatz])).get(ersatz)).toMatchObject({ issueDate: "2026-03-01", dueDate: "2026-03-16" });
  });

  it("Rangliste: Summe, Anteile, Top-N, Vorjahr; Stornos verrechnet", async () => {
    await rechnung(a, 600_00, "2026-02-01");
    const storniert = await rechnung(a, 400_00, "2026-03-01");
    await invoices.cancelInvoice(actor, storniert.id, "2026-03-05");
    await rechnung(b, 300_00, "2026-04-01");
    await rechnung(b, 100_00, "2025-04-01");

    const bericht = await kunden.kundenBericht(jahr2026, heute);
    const [zeileA, zeileB] = bericht.zeilen;
    expect(bericht.zeilen.map((z) => z.name)).toEqual(["Nordwerk Software GmbH", "Bergmann KG"]);
    // Original und Storno heben sich auf
    expect(zeileA).toMatchObject({ netto: 600_00, anteilBp: 6_667, vorjahrNetto: 0, anzahlRechnungen: 2 });
    expect(zeileB).toMatchObject({ netto: 300_00, anteilBp: 3_333, vorjahrNetto: 100_00, anzahlRechnungen: 1 });
    expect(bericht.netto).toBe(900_00);
    expect(bericht.abhaengigkeit).toEqual({ top1Bp: 6_667, top3Bp: 10_000, top5Bp: 10_000 });
    // Dieselbe Summe wie der Umsatz aus den festgeschriebenen Rechnungen des Jahres
    const [umsatz] = await sql`select sum(net)::int as summe from invoices where status = 'final' and issue_date between '2026-01-01' and '2026-12-31'`;
    expect(bericht.netto).toBe(umsatz!.summe);
  }, 60_000);

  it("Zahlungsdauer je Kunde: Teilzahlungen nach Betrag gewichtet; Stornierte und unbezahlte Rechnungen zählen nicht", async () => {
    const r1 = await rechnung(a, 100_00, "2026-03-01"); // Frist 14 Tage: fällig 16.03., bezahlt nach 24 Tagen, 9 über Fälligkeit
    await zahle(r1.id, 119_00, "2026-03-25");
    const r2 = await rechnung(a, 100_00, "2026-03-01"); // je 59,50 € nach 9 und nach 29 Tagen über Fälligkeit: 19
    await zahle(r2.id, 59_50, "2026-03-25");
    await zahle(r2.id, 59_50, "2026-04-14");
    const bezahltUndStorniert = await rechnung(a, 100_00, "2026-03-01");
    await zahle(bezahltUndStorniert.id, 119_00, "2026-09-01");
    await invoices.cancelInvoice(actor, bezahltUndStorniert.id, "2026-09-02");
    await rechnung(a, 100_00, "2026-03-01"); // unbezahlt

    const zeile = (await kunden.kundenBericht(jahr2026, heute)).zeilen[0]!;
    expect(zeile.dauer).toEqual({ anzahl: 2, durchschnittBisZahlung: 29, durchschnittUeberFaelligkeit: 14, medianUeberFaelligkeit: 14, puenktlichBp: 0 });
  }, 120_000);

  it("Skonto in der Frist zählt als pünktlich; Forderungsausfall steht gesondert und nicht in der Dauer; Mahnungen werden gezählt", async () => {
    const skonto = await rechnung(b, 100_00, "2026-05-01"); // fällig 16.05.
    await zahle(skonto.id, 115_43, "2026-05-08");
    await bank.writeOff(actor, { kind: "skonto", invoiceId: skonto.id, date: "2026-05-08" });
    const ausfall = await rechnung(b, 200_00, "2026-05-01");
    await dunning.createDunning(
      actor,
      { invoiceId: ausfall.id, level: 1, dueDate: "2026-06-30", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
      "2026-06-20",
    );
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: ausfall.id, date: "2026-08-01" });

    const zeile = (await kunden.kundenBericht(jahr2026, heute)).zeilen[0]!;
    expect(zeile.dauer).toMatchObject({ anzahl: 1, durchschnittBisZahlung: 7, durchschnittUeberFaelligkeit: -7, puenktlichBp: 10_000 });
    expect(zeile.mahnungen).toBe(1);
    expect(zeile.ausgebucht).toEqual({ anzahl: 1, betrag: 238_00 });
  }, 120_000);

  it("Forderungsausfall zählt nur den ausgebuchten Rest und Teilausbuchungen; Aufhebungen fallen wieder weg", async () => {
    const rest = await rechnung(a, 100_00, "2026-05-01");
    await zahle(rest.id, 100_00, "2026-05-08");
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: rest.id, date: "2026-08-01" });
    expect((await kunden.kundenBericht(jahr2026, heute)).zeilen[0]!.ausgebucht).toEqual({ anzahl: 1, betrag: 19_00 });

    const teilweise = await rechnung(a, 200_00, "2026-05-02");
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: teilweise.id, date: "2026-08-02", amount: 30_00 });
    expect((await kunden.kundenBericht(jahr2026, heute)).zeilen[0]!.ausgebucht).toEqual({ anzahl: 2, betrag: 49_00 });

    const [ausbuchung] = await sql`select id from write_offs where invoice_id = ${teilweise.id} and kind = 'forderungsausfall'`;
    await bank.reverseWriteOff(actor, ausbuchung!.id, "2026-08-03");
    expect((await kunden.kundenBericht(jahr2026, heute)).zeilen[0]!.ausgebucht).toEqual({ anzahl: 1, betrag: 19_00 });
  }, 120_000);

  it("Rechnungen ohne Kontakt fehlen in der Rangliste und stehen als Summe darunter", async () => {
    await rechnung(a, 100_00, "2026-02-01");
    const ohne = await rechnung(b, 50_00, "2026-02-01");
    await sql`alter table invoices disable trigger user`;
    await sql`update invoices set contact_id = null where id = ${ohne.id}`;
    await sql`alter table invoices enable trigger user`;

    const bericht = await kunden.kundenBericht(jahr2026, heute);
    expect(bericht.zeilen.map((z) => z.name)).toEqual(["Nordwerk Software GmbH"]);
    expect(bericht.ohneKontakt).toEqual({ netto: 50_00, anzahlRechnungen: 1 });
    expect(bericht.netto).toBe(150_00);
  }, 60_000);

  describe("Status, Rechnungen hinter den Zahlen und CSV (#3181)", () => {
    const q1 = { von: "2026-01-01", bis: "2026-03-31" };
    const q3 = { von: "2026-07-01", bis: "2026-09-30" };
    const monatlichBisMaerz = async () => {
      for (const monat of ["01", "02", "03"]) await rechnung(a, 100_00, `2026-${monat}-15`);
    };

    it("monatlich bis März, im Juli eingeschlafen: auch als Zeile ohne Umsatz im 3. Quartal, bei Schwelle 4 nicht", async () => {
      await monatlichBisMaerz();
      await rechnung(b, 50_00, "2026-07-02");

      const jahr = await kunden.kundenBericht(jahr2026, "2026-07-10");
      expect(jahr.zeilen.map((z) => [z.name, z.netto, z.status, z.letzteRechnung])).toEqual([
        ["Nordwerk Software GmbH", 300_00, "eingeschlafen", "2026-03-15"],
        ["Bergmann KG", 50_00, "neu", "2026-07-02"],
      ]);
      const quartal = await kunden.kundenBericht(q3, "2026-07-10");
      expect(quartal.zeilen.map((z) => [z.name, z.netto, z.anzahlRechnungen, z.status])).toEqual([
        ["Bergmann KG", 50_00, 1, "neu"],
        ["Nordwerk Software GmbH", 0, 0, "eingeschlafen"],
      ]);
      expect(quartal.netto).toBe(50_00);
      expect((await kunden.kundenBericht(q3, "2026-07-10", 4)).zeilen.map((z) => z.name)).toEqual(["Bergmann KG"]);
    }, 60_000);

    it("eine Korrektur hält einen Kunden nicht wach", async () => {
      await monatlichBisMaerz();
      const [maerz] = await sql`select id from invoices where issue_date = '2026-03-15'`;
      // 1,00 € vorab: Eine Korrektur über den vollen, unbezahlten Betrag wäre ein Storno (#2037)
      await bank.createCashInvoiceEntry(actor, { invoiceId: maerz!.id, date: "2026-06-01", amount: 1_00 }, "2026-06-01");
      const korrektur = await invoices.createCorrection(actor, maerz!.id, "2026-07-02");
      expect((await invoices.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand)).kind).toBe("korrektur");
      const [zeile] = (await kunden.kundenBericht(jahr2026, "2026-07-10")).zeilen;
      expect(zeile).toMatchObject({ status: "eingeschlafen", letzteRechnung: "2026-03-15", netto: 200_00, anzahlRechnungen: 3 });
    }, 60_000);

    /** Januar bis März monatlich, der März storniert und durch eine Rechnung vom selben Tag wie das Storno ersetzt */
    const maerzErsetzt = async (storno: string, ersatz = storno) => {
      await rechnung(a, 100_00, "2026-01-15");
      await rechnung(a, 100_00, "2026-02-15");
      const original = await rechnung(a, 100_00, "2026-03-15", { leistung: "2026-03-15" });
      await invoices.cancelInvoice(actor, original.id, storno);
      return rechnung(a, 100_00, ersatz, { leistung: "2026-03-15", ersetzt: original.id });
    };
    const stand = async (zeitraum: { von: string; bis: string }, tag: string) => {
      const [z] = (await kunden.kundenBericht(zeitraum, tag)).zeilen;
      return z && [z.status, z.letzteRechnung, z.netto, z.anzahlRechnungen];
    };

    it("eine Ersatzrechnung zählt mit dem Tag der ursprünglichen, auch wenn sie selbst ersetzt wird; der Umsatz bleibt", async () => {
      const ersatz = await maerzErsetzt("2026-07-01");
      expect(await stand(jahr2026, "2026-07-10")).toEqual(["eingeschlafen", "2026-03-15", 300_00, 4]);
      expect(await stand(q1, "2026-07-10")).toEqual(["neu", "2026-03-15", 300_00, 3]);
      expect(await stand(q3, "2026-07-10")).toEqual(["eingeschlafen", "2026-03-15", 0, 1]);
      await invoices.cancelInvoice(actor, ersatz.id, "2026-07-05");
      await rechnung(a, 100_00, "2026-07-06", { leistung: "2026-03-15", ersetzt: ersatz.id });
      expect(await stand(jahr2026, "2026-07-10")).toEqual(["eingeschlafen", "2026-03-15", 300_00, 5]);
    }, 60_000);

    it("eine Rechnung aus dem Vorjahr, im Januar ersetzt, macht den Kunden nicht neu", async () => {
      const original = await rechnung(a, 100_00, "2025-12-10", { leistung: "2025-12-10" });
      await invoices.cancelInvoice(actor, original.id, "2026-01-10");
      await rechnung(a, 100_00, "2026-01-10", { leistung: "2025-12-10", ersetzt: original.id });
      expect(await stand(jahr2026, "2026-01-20")).toEqual(["aktiv", "2025-12-10", 0, 1]);
      expect(await stand({ von: "2025-01-01", bis: "2025-12-31" }, "2026-01-20")).toEqual(["neu", "2025-12-10", 100_00, 1]);
    }, 60_000);

    it("eine stornierte Ersatzrechnung zählt ab ihrem Storno nicht mehr", async () => {
      const ersatz = await maerzErsetzt("2026-05-02", "2026-05-04");
      // Zwischen Storno und Ersatz gilt die Rechnung weiter: dieselbe Leistung, nur der Beleg wechselt
      expect(await stand(jahr2026, "2026-05-03")).toEqual(["neu", "2026-03-15", 300_00, 4]);
      await invoices.cancelInvoice(actor, ersatz.id, "2026-05-20");
      expect(await stand(jahr2026, "2026-05-19")).toEqual(["neu", "2026-03-15", 200_00, 4]);
      expect(await stand(jahr2026, "2026-05-20")).toEqual(["neu", "2026-02-15", 200_00, 4]);
    }, 60_000);

    it("ein Storno nach dem Zeitraum ändert dessen Status nicht, ab seinem Tag aber den des laufenden Jahres", async () => {
      const storniert = await rechnung(a, 100_00, "2026-02-10");
      await invoices.cancelInvoice(actor, storniert.id, "2026-04-02");
      expect(await stand(q1, heute)).toEqual(["neu", "2026-02-10", 100_00, 1]);
      expect(await stand(jahr2026, "2026-04-01")).toEqual(["neu", "2026-02-10", 0, 1]);
      expect(await stand(jahr2026, "2026-04-02")).toEqual(["aktiv", null, 0, 1]);
    }, 60_000);

    it("0,00 € im Vorjahr: Rechnung und Storno heben sich auf, bleiben aber als Belege gezählt", async () => {
      const storniert = await rechnung(a, 100_00, "2025-03-01");
      await invoices.cancelInvoice(actor, storniert.id, "2025-03-05");
      await rechnung(a, 100_00, "2026-03-01");
      await rechnung(b, 50_00, "2026-03-01");
      const { zeilen } = await kunden.kundenBericht(jahr2026, heute);
      expect(zeilen.map((z) => [z.vorjahrNetto, z.vorjahrBelege])).toEqual([
        [0, 2],
        [0, 0],
      ]);
    }, 60_000);

    it("Entwurf, stornierte Rechnung und Storno halten einen Kunden nicht wach", async () => {
      await monatlichBisMaerz();
      const storniert = await rechnung(a, 400_00, "2026-06-01");
      await invoices.cancelInvoice(actor, storniert.id, "2026-07-01");
      await invoices.createDraft(actor, {
        contactId: a,
        issueDate: "2026-07-05",
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: 100_00, taxRate: 1900 as const }],
      });
      const [zeile] = (await kunden.kundenBericht(q3, "2026-07-10")).zeilen;
      // Das Storno vom 01.07. zählt im 3. Quartal negativ, die Rechnung vom 01.06. gehört ins 2.
      expect(zeile).toMatchObject({ status: "eingeschlafen", letzteRechnung: "2026-03-15", netto: -400_00, anzahlRechnungen: 0 });
    }, 60_000);

    it("Quartal und freier Zeitraum: Zeilen und Rechnungen ohne Kontakt ergeben den Umsatz der festgeschriebenen Rechnungen", async () => {
      await monatlichBisMaerz();
      await rechnung(b, 70_01, "2026-02-10");
      const storniert = await rechnung(b, 30_00, "2026-02-11");
      await invoices.cancelInvoice(actor, storniert.id, "2026-04-02");
      const ohne = await rechnung(b, 5_00, "2026-03-31");
      await sql`alter table invoices disable trigger user`;
      await sql`update invoices set contact_id = null where id = ${ohne.id}`;
      await sql`alter table invoices enable trigger user`;

      // Q1: 3 × 100,00 + 70,01 + 30,00 + 5,00; 11.02. bis 02.04.: 2 × 100,00 + 30,00 − 30,00 + 5,00
      for (const [zeitraum, erwartet] of [
        [q1, 405_01],
        [{ von: "2026-02-11", bis: "2026-04-02" }, 205_00],
      ] as const) {
        const bericht = await kunden.kundenBericht(zeitraum, heute);
        const [umsatz] =
          await sql`select sum(net)::int as summe from invoices where status = 'final' and issue_date between ${zeitraum.von} and ${zeitraum.bis}`;
        expect(bericht.netto).toBe(erwartet);
        expect(umsatz!.summe).toBe(erwartet);
        expect(bericht.zeilen.reduce((s, z) => s + z.netto, 0) + bericht.ohneKontakt.netto).toBe(erwartet);
        expect((await kunden.kundenRechnungen(zeitraum, heute, "ohne", "umsatz")).map((r) => r.id)).toEqual([ohne.id]);
      }
    }, 120_000);

    it("die Rechnungen hinter einer Zahl ergeben die Zahl", async () => {
      const bezahlt = await rechnung(a, 100_00, "2026-03-01");
      await zahle(bezahlt.id, 119_00, "2026-03-25");
      const storniert = await rechnung(a, 400_00, "2026-03-02");
      await invoices.cancelInvoice(actor, storniert.id, "2026-03-05");
      const ausfall = await rechnung(a, 200_00, "2026-05-01");
      await dunning.createDunning(
        actor,
        { invoiceId: ausfall.id, level: 1, dueDate: "2026-06-30", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
        "2026-06-20",
      );
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: ausfall.id, date: "2026-08-01" });
      await rechnung(a, 70_00, "2025-05-01");
      await rechnung(b, 999_00, "2026-05-01");

      const zeile = (await kunden.kundenBericht(jahr2026, heute)).zeilen.find((z) => z.contactId === a)!;
      const hinter = (zahl: Parameters<typeof kunden.kundenRechnungen>[3]) => kunden.kundenRechnungen(jahr2026, heute, a, zahl);
      const netto = async (zahl: "umsatz" | "vorjahr") => (await hinter(zahl)).reduce((s, r) => s + r.netto, 0);
      expect([zeile.netto, await netto("umsatz")]).toEqual([300_00, 300_00]);
      expect((await hinter("umsatz")).map((r) => r.issueDate)).toEqual(["2026-05-01", "2026-03-05", "2026-03-02", "2026-03-01"]);
      expect([zeile.vorjahrNetto, await netto("vorjahr")]).toEqual([70_00, 70_00]);
      expect([zeile.anzahlRechnungen, (await hinter("rechnungen")).length]).toEqual([3, 3]);
      expect((await hinter("umsatz")).map((r) => r.kind).sort()).toEqual(["rechnung", "rechnung", "rechnung", "storno"]);
      expect((await hinter("zahlung")).map((r) => [r.id, r.dauer?.tageBisZahlung])).toEqual([[bezahlt.id, zeile.dauer!.durchschnittBisZahlung]]);
      expect([zeile.mahnungen, (await hinter("mahnungen")).map((r) => [r.id, r.mahnungen])]).toEqual([1, [[ausfall.id, 1]]]);
      expect([zeile.ausgebucht.betrag, (await hinter("ausgebucht")).map((r) => r.ausgebucht)]).toEqual([238_00, [238_00]]);
    }, 120_000);

    it("CSV: Vorjahr, Mahnungen, Ausgebuchtes und Status in ihrer Spalte, gerechnet mit der gewählten Schwelle", async () => {
      await monatlichBisMaerz();
      await rechnung(a, 70_00, "2025-05-01");
      const ausfall = await rechnung(a, 200_00, "2026-03-20");
      await mahne(ausfall.id, 1, "2026-04-20", "2026-04-30");
      await mahne(ausfall.id, 2, "2026-05-10", "2026-05-20");
      await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: ausfall.id, date: "2026-08-01" });
      const csv = async (schwelle: number) =>
        (await kundenExport.kundenDatei({ zeitraum: jahr2026, schwelle }, {}, "2026-08-05")).csv.trimEnd().split("\r\n").slice(1);
      const zahlen = "Nordwerk Software GmbH;500,00;100,00;70,00;4;;;;2;1;238,00";
      expect(await csv(3)).toEqual([`${zahlen};Eingeschlafen;2026-03-20`]);
      expect(await csv(6)).toEqual([`${zahlen};Wiederkehrend;2026-03-20`]);
      // Zwei Mahnungen zu einer Rechnung zählen beide, in der Rangliste wie in der Liste dahinter
      expect((await kunden.kundenRechnungen(jahr2026, heute, a, "mahnungen")).map((r) => [r.id, r.mahnungen])).toEqual([[ausfall.id, 2]]);
    }, 60_000);

    it("CSV: dieselben Zeilen wie die Tabelle, negative Tage als Zahl, ein Name mit = am Anfang als Text", async () => {
      const formel = await neuerKontakt("10003", "=SUMME(A1)");
      const bezahlt = await rechnung(formel, 100_00, "2026-03-01");
      await zahle(bezahlt.id, 119_00, "2026-03-09");
      await rechnung(a, 300_00, "2026-04-01");
      await rechnung(b, 200_00, "2026-05-01");
      const { csv, filename } = await kundenExport.kundenDatei({ zeitraum: jahr2026, schwelle: 3 }, { sort: "name", dir: "ab" }, heute);
      const zeilen = csv.replace("\ufeff", "").trimEnd().split("\r\n");
      expect(filename).toBe("Kunden-2026-Testfirma.csv");
      expect(zeilen.slice(1)).toEqual([
        "Nordwerk Software GmbH;300,00;50,00;0,00;1;;;;0;0;0,00;Neu;2026-04-01",
        "Bergmann KG;200,00;33,33;0,00;1;;;;0;0;0,00;Neu;2026-05-01",
        // Bezahlt nach 8 Tagen, fällig war der 15.03. (Sonntag), Frist bis 16.03.: 7 Tage davor
        "'=SUMME(A1);100,00;16,67;0,00;1;8,00;-7,00;100,00;0;0;0,00;Neu;2026-03-01",
      ]);
      const gefiltert = await kundenExport.kundenDatei({ zeitraum: jahr2026, schwelle: 3 }, { suche: "berg" }, heute);
      expect(gefiltert.csv.trimEnd().split("\r\n").slice(1)).toEqual([zeilen[2]]);
    }, 60_000);
  });
});
