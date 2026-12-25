import { randomUUID } from "node:crypto";
import { arbeitszimmerAufstellungPdfData } from "@haben/dokumente";
import { sql as query } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Jahresaufstellung Arbeitszimmer: Zahlungsdatum nach § 11 Abs. 2 EStG (#3525, #3538), gegen Postgres. Die Aufstellung holt
 * ihre Ereignisse aus demselben EÜR-Lauf wie die Anlage EÜR: Ein Beleg auf Ziel zählt im Jahr der Zahlung, eine Teilzahlung
 * trägt ihren anteiligen Betrag, eine Verrechnung zählt am Tag der Aufrechnung, ein Zahlungsstorno steht mit umgekehrtem
 * Vorzeichen am Tag der Gegenbuchung. Ein Beleg ohne Zahlung steht ohne Datum im Block „Ohne Zahlung“. Alle Beträge,
 * Flächen und Belege sind erfunden und rund.
 */

describe.skipIf(!testDatabaseUrl)("Jahresaufstellung Arbeitszimmer: Zahlungsdatum (#3525, Postgres)", () => {
  let bank: typeof import("../bank/index.ts");
  let documents: typeof import("../belege/documents.ts");
  let annual: typeof import("./annual.ts");
  let aufstellung: typeof import("./arbeitszimmer-aufstellung.ts");
  let pauschalen: typeof import("../buchhaltung/pauschalen.ts");
  let database: typeof import("../../db/index.ts");
  let mitAkteur: typeof import("../../db/actor.ts").withActor;
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    documents = await import("../belege/documents.ts");
    annual = await import("./annual.ts");
    aufstellung = await import("./arbeitszimmer-aufstellung.ts");
    pauschalen = await import("../buchhaltung/pauschalen.ts");
    database = await import("../../db/index.ts");
    mitAkteur = (await import("../../db/actor.ts")).withActor;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    seq = 0;
    await leeren(
      sql,
    )`truncate document_settlements, document_cancellations, write_offs, vat_returns, allocations, cash_entries, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, document_splits, document_amounts, documents, recurring_documents, pauschalen, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, kleinunternehmer, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03', false, 'einzelunternehmen')`;
  });

  /** 24 von 48 qm: die Hälfte betrieblich, die Hälfte privat */
  const flaeche = { kind: "area", business: 24_000, total: 48_000 } as const;

  interface Position {
    category: "arbeitszimmer" | "privatentnahme";
    ownAccountId: null;
    taxRate: number;
    net: number;
    tax?: number | null;
    description: string;
    parentId: number | null;
    allocation?: { kind: "area"; business: number; total: number } | null;
  }

  /** Einen Arbeitszimmer-Beleg anlegen und buchen; die Beträge je Satz sind die Summe seiner Positionen */
  async function azBeleg(datum: string, positionen: Position[], payment: "bank" | "privat" = "bank", paidAt?: string) {
    seq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x53, seq % 256, Math.floor(seq / 256), 61]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `az-zahlung-${seq}.jpg` });
    const jeSatz = new Map<number, { net: number; tax: number }>();
    for (const p of positionen) {
      const satz = jeSatz.get(p.taxRate) ?? { net: 0, tax: 0 };
      jeSatz.set(p.taxRate, { net: satz.net + p.net, tax: satz.tax + (p.tax ?? Math.round((p.net * p.taxRate) / 10_000)) });
    }
    await documents.updateDocument(actor, id, {
      supplierName: "Hausverwaltung Muster",
      supplierUstId: "",
      invoiceNumber: `AZ-${seq}`,
      documentDate: datum,
      dueDate: null,
      category: null,
      payment,
      paidAt: paidAt ?? null,
      note: "",
      privateShare: 0,
      reverseCharge: null,
      currency: "EUR",
      exchangeRate: null,
      amounts: [...jeSatz].map(([taxRate, betrag]) => ({ taxRate, net: betrag.net, tax: betrag.tax })),
      positions: positionen,
    } as Parameters<typeof documents.updateDocument>[2]);
    await documents.bookDocument(actor, id);
    return id;
  }

  /** Einen gewöhnlichen Beleg (Software) für eine Verrechnung anlegen und buchen */
  async function fremdBeleg(datum: string, net: number) {
    seq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x53, seq % 256, Math.floor(seq / 256), 61]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `fremd-${seq}.jpg` });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Hausverwaltung Muster",
        supplierUstId: "",
        invoiceNumber: `F-${seq}`,
        documentDate: datum,
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
      }),
    );
    await documents.bookDocument(actor, id);
    return id;
  }

  /** Umsätze im Kontoauszug (DKB-CSV), Beträge wie „-119,00“ */
  async function importRows(rows: [datum: string, betrag: string][]) {
    seq++;
    const header = `"Girokonto";"DE12 1203 0000 1234 5678 90"\n""\n`;
    const columns = `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n`;
    const lines = rows.map(([datum, betrag], i) =>
      [datum, datum, "Gebucht", "Testfirma", "Lieferant", `Zahlung ${i}`, "Ausgang", "DE02100100100006820101", betrag, "", "", ""]
        .map((c) => `"${c}"`)
        .join(";"),
    );
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(`${header + columns + lines.join("\n")}\n`), filename: `z-${seq}.csv` }, null);
  }

  const txAm = async (bookingDate: string) => (await sql`select id from bank_transactions where booking_date = ${bookingDate}`)[0]!.id as string;

  const zeilen = (a: import("@haben/core").ArbeitszimmerAufstellung) => [...a.halbjahre.flatMap((h) => h.monate.flatMap((m) => m.zeilen)), ...a.ohneZahlung];

  it("1. Jahres-Grenze: Der 2025 gebuchte, am 08.01.2026 bezahlte Beleg steht im 2026er-Blatt und im 2025er nur unter „Ohne Zahlung“", async () => {
    const id = await azBeleg("2025-12-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete Dezember", parentId: null },
    ]);
    await importRows([["08.01.26", "-119,00"]]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-01-08"), documentId: id, amount: -11_900 });

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(1);
    expect(a.halbjahre[0]!.monate.map((m) => [m.name, m.zeilen.length])).toEqual([["Januar", 1]]);
    expect(zeilen(a)[0]).toMatchObject({
      referenz: "az-zahlung-1.jpg",
      datum: "2026-01-08",
      betrieblich: 10_000,
      netto: 10_000,
      steuer: 1_900,
      brutto: 11_900,
      privat: 0,
    });
    expect(a.zusammenfassung).toEqual({ netto: 10_000, steuer: 1_900, brutto: 11_900, privat: 0, gesamt: 11_900, vorsteuerAbziehbar: 1_900 });
    // Auch die Anlage EÜR zählt den Beleg im Jahr der Zahlung
    expect((await annual.euerYear(2026)).figures.arbeitszimmer ?? 0).toBe(10_000);

    const vorjahr = (await aufstellung.arbeitszimmerAufstellungJahr(2025))!;
    expect(vorjahr).not.toBeNull();
    expect(vorjahr.kopf.zeilen).toBe(0);
    expect(vorjahr.kopf.zeitraum).toBeNull();
    expect(vorjahr.halbjahre.every((h) => h.monate.length === 0)).toBe(true);
    expect(vorjahr.ohneZahlung).toHaveLength(1);
    expect(vorjahr.ohneZahlung[0]).toMatchObject({ referenz: "az-zahlung-1.jpg", datum: null, betrieblich: 10_000 });
    expect(vorjahr.zusammenfassung.gesamt).toBe(0);
  }, 30_000);

  it("2. Teilzahlung: zwei Zahlungen ergeben zwei Zeilen mit kumulativ geteilten Spalten (214,20 € Beleg, je 107,10 €)", async () => {
    // Position Arbeitszimmer 90,00 netto / 17,10 USt, Entnahme 90,00 / 17,10 (50 % privat): Beleg 214,20 € brutto
    const id = await azBeleg("2025-09-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 9_000, description: "Miete September", parentId: null },
      {
        category: "privatentnahme",
        ownAccountId: null,
        taxRate: 1900,
        net: 9_000,
        tax: 1_710,
        description: "",
        parentId: 1,
        allocation: flaeche,
      },
    ]);
    await importRows([
      ["03.02.26", "-107,10"],
      ["04.03.26", "-107,10"],
    ]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-02-03"), documentId: id, amount: -10_710 });
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-03-04"), documentId: id, amount: -10_710 });

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(2);
    expect(a.halbjahre[0]!.monate.map((m) => [m.name, m.zeilen.length])).toEqual([
      ["Februar", 1],
      ["März", 1],
    ]);
    const rows = zeilen(a);
    expect(rows).toHaveLength(2);
    expect(rows.map((z) => [z.datum, z.netto, z.steuer, z.brutto, z.privat, z.betrieblich])).toEqual([
      ["2026-02-03", 4_500, 855, 5_355, 5_355, 4_500],
      ["2026-03-04", 4_500, 855, 5_355, 5_355, 4_500],
    ]);
    expect(a.zusammenfassung).toEqual({ netto: 9_000, steuer: 1_710, brutto: 10_710, privat: 10_710, gesamt: 21_420, vorsteuerAbziehbar: 1_710 });
    // Beide Zeilen gehören zu einem Beleg mit einer Kennung
    expect(a.belege).toHaveLength(1);
    expect(rows.map((z) => z.belegId)).toEqual(["A", "A"]);
  }, 30_000);

  it("3. Direkt gebucht (privat bezahlt) am 02.04.2026 steht an seinem Buchungstag", async () => {
    await azBeleg(
      "2026-04-02",
      [{ category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Abschlag April", parentId: null }],
      "privat",
    );
    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(1);
    expect(a.halbjahre[0]!.monate.map((m) => m.name)).toEqual(["April"]);
    expect(zeilen(a)[0]).toMatchObject({ datum: "2026-04-02", betrieblich: 10_000, netto: 10_000, steuer: 1_900, privat: 0 });
    expect(a.ohneZahlung).toEqual([]);
  }, 30_000);

  it("4. Verrechnung vom 05.05.2026 steht an diesem Tag", async () => {
    const miete = await azBeleg("2026-03-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete März", parentId: null },
    ]);
    const gutschrift = await fremdBeleg("2026-04-20", -10_000);
    await bank.settleDocuments(actor, { documentId: miete, counterDocumentId: gutschrift, amount: 11_900, date: "2026-05-05", note: "Verrechnung" });

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(1);
    expect(a.halbjahre[0]!.monate.map((m) => m.name)).toEqual(["Mai"]);
    expect(zeilen(a)[0]).toMatchObject({
      referenz: "az-zahlung-1.jpg",
      datum: "2026-05-05",
      betrieblich: 10_000,
      netto: 10_000,
      steuer: 1_900,
      brutto: 11_900,
      privat: 0,
    });
  }, 30_000);

  it("5. Zahlungsstorno: Zahlung 01.03.2026 und Gegenbuchung 01.07.2026 stehen mit Vorzeichen, Summe 0", async () => {
    const id = await azBeleg("2026-01-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete Januar", parentId: null },
    ]);
    await importRows([["01.03.26", "-119,00"]]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-03-01"), documentId: id, amount: -11_900 });
    const [allocation] = await sql<{ id: string }[]>`select id from allocations where document_id = ${id}`;
    await bank.reverseAllocation(actor, allocation!.id, "2026-07-01");

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(2);
    expect(a.halbjahre[0]!.monate.map((m) => m.name)).toEqual(["März"]);
    expect(a.halbjahre[1]!.monate.map((m) => m.name)).toEqual(["Juli"]);
    const rows = zeilen(a);
    expect(rows.map((z) => [z.datum, z.netto, z.steuer, z.brutto, z.privat, z.betrieblich])).toEqual([
      ["2026-03-01", 10_000, 1_900, 11_900, 0, 10_000],
      ["2026-07-01", -10_000, -1_900, -11_900, 0, -10_000],
    ]);
    expect(a.zusammenfassung).toEqual({ netto: 0, steuer: 0, brutto: 0, privat: 0, gesamt: 0, vorsteuerAbziehbar: 0 });
  }, 30_000);

  it("6. Zwei Arbeitszimmer-Zeilen (19 % und 7 %) mit einer Zahlung ergeben je Ereignis zwei Zeilen", async () => {
    const id = await azBeleg("2026-02-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Strom 19 %", parentId: null },
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 700, net: 10_000, description: "Strom 7 %", parentId: null },
    ]);
    await importRows([["15.03.26", "-226,00"]]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-03-15"), documentId: id, amount: -22_600 });

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(2);
    const rows = zeilen(a);
    expect(rows).toHaveLength(2);
    expect(rows.map((z) => [z.datum, z.bezeichnung, z.netto, z.steuer, z.brutto, z.betrieblich])).toEqual([
      ["2026-03-15", "Strom 19 %", 10_000, 1_900, 11_900, 10_000],
      ["2026-03-15", "Strom 7 %", 10_000, 700, 10_700, 10_000],
    ]);
    expect(a.zusammenfassung).toEqual({ netto: 20_000, steuer: 2_600, brutto: 22_600, privat: 0, gesamt: 22_600, vorsteuerAbziehbar: 2_600 });
    expect(a.belege).toHaveLength(1);
  }, 30_000);

  it("7. Beleg ohne Zahlung, nur dieser im Jahr: Blatt existiert, Block „Ohne Zahlung“ 1 Zeile, alle Summen 0,00", async () => {
    await azBeleg("2026-02-10", [{ category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete Februar", parentId: null }]);

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a).not.toBeNull();
    expect(a.kopf.zeilen).toBe(0);
    expect(a.kopf.zeitraum).toBeNull();
    expect(a.ohneZahlung).toHaveLength(1);
    expect(a.ohneZahlung[0]).toMatchObject({ referenz: "az-zahlung-1.jpg", datum: null, netto: 10_000, steuer: 1_900, brutto: 11_900, betrieblich: 10_000 });
    expect(a.zusammenfassung).toEqual({ netto: 0, steuer: 0, brutto: 0, privat: 0, gesamt: 0, vorsteuerAbziehbar: 0 });
    expect(await aufstellung.arbeitszimmerAufstellungVorhanden(2026)).toBe(true);
  }, 30_000);

  it("8. Ratenzahlung über die Jahresgrenze: Das Blatt führt den Rest fort wie die Anlage EÜR, ohne Hinweis (#3538)", async () => {
    // 20.000,00 € netto zu 0 %: Arbeitszimmer 3.333,33, Entnahme 16.666,67; zwei Raten zu je 10.000,00 € (halbe Belegsumme).
    // Die Hälfte von 3.333,33 € sind 1.666,665 €: im ersten Jahr 1.666,67 €, im zweiten der Rest von 1.666,66 €.
    const id = await azBeleg("2025-11-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 0, net: 333_333, description: "Miete November", parentId: null },
      { category: "privatentnahme", ownAccountId: null, taxRate: 0, net: 1_666_667, description: "", parentId: 1 },
    ]);
    await importRows([
      ["01.12.25", "-10000,00"],
      ["15.01.26", "-10000,00"],
    ]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2025-12-01"), documentId: id, amount: -1_000_000 });
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-01-15"), documentId: id, amount: -1_000_000 });

    const euer25 = await annual.euerYear(2025);
    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2025))!;
    expect(euer25.figures.arbeitszimmer).toBe(166_667);
    expect(zeilen(a).map((z) => [z.datum, z.betrieblich])).toEqual([["2025-12-01", 166_667]]);
    expect(a.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([]);

    const euer26 = await annual.euerYear(2026);
    const b = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(euer26.figures.arbeitszimmer).toBe(166_666);
    expect(zeilen(b).map((z) => [z.datum, z.betrieblich])).toEqual([["2026-01-15", 166_666]]);
    const firma = { name: "Testfirma", strasse: "Musterstraße 1", plz: "93047", ort: "Regensburg" };
    // #3624: Die E6003101-Zeile trägt die EÜR-Figur (ohne Jahrespauschale)
    expect(arbeitszimmerAufstellungPdfData(a, firma, "2025-12-31").euerZeile).toBe(
      "In Anlage EÜR, Kennzahl E6003101, berücksichtigte tatsächliche Aufwendungen: 1.666,67 €",
    );
    expect(arbeitszimmerAufstellungPdfData(b, firma, "2026-12-31").euerZeile).toBe(
      "In Anlage EÜR, Kennzahl E6003101, berücksichtigte tatsächliche Aufwendungen: 1.666,66 €",
    );
    expect(b.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([]);
  }, 30_000);

  it("9. Raten über die Jahresgrenze: die drei Blätter ergeben zusammen den Beleg, jedes für sich die Anlage EÜR (#3538)", async () => {
    // Beleg 119,00 € (100,00 netto + 19,00 USt), drei Raten 39,67 / 39,67 / 39,66 in drei Kalenderjahren. 100,00 × 39,67 / 119,00
    // sind 33,3361 €. Nach der zweiten Rate sind 66,67 € Aufwand und 12,67 € USt bezahlt, das zweite Jahr trägt davon den Rest.
    // Einzeln gerundet wären es zusammen 100,01 € und 18,99 €.
    const id = await azBeleg("2025-11-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete November", parentId: null },
    ]);
    await importRows([
      ["01.12.25", "-39,67"],
      ["05.01.26", "-39,67"],
      ["10.01.27", "-39,66"],
    ]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2025-12-01"), documentId: id, amount: -3_967 });
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2026-01-05"), documentId: id, amount: -3_967 });
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2027-01-10"), documentId: id, amount: -3_966 });

    const blatt = async (jahr: number) => {
      const a = (await aufstellung.arbeitszimmerAufstellungJahr(jahr))!;
      return {
        jahr,
        zeile: zeilen(a)[0]!,
        anzahlZeilen: zeilen(a).length,
        hinweise: a.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR")),
        euer: (await annual.euerYear(jahr)).figures.arbeitszimmer ?? 0,
      };
    };
    const blaetter = [await blatt(2025), await blatt(2026), await blatt(2027)];
    expect(blaetter.map((b) => b.anzahlZeilen)).toEqual([1, 1, 1]);
    expect(blaetter.map((b) => [b.jahr, b.zeile.netto, b.zeile.steuer, b.zeile.brutto, b.zeile.betrieblich, b.euer])).toEqual([
      [2025, 3_334, 633, 3_967, 3_334, 3_334],
      [2026, 3_333, 634, 3_967, 3_333, 3_333],
      [2027, 3_333, 633, 3_966, 3_333, 3_333],
    ]);
    expect(blaetter.reduce((summe, b) => summe + b.zeile.betrieblich, 0)).toBe(10_000);
    expect(blaetter.reduce((summe, b) => summe + b.zeile.steuer, 0)).toBe(1_900);
    // Blatt und Anlage EÜR stimmen in jedem der drei Jahre überein, deshalb steht kein Abgleich-Hinweis auf dem Blatt
    expect(blaetter.map((b) => b.hinweise.length)).toEqual([0, 0, 0]);
  }, 60_000);

  it("10. Abgleich 2023: verbleibende Tagespauschale neben einer Ratenzahlung über die Jahresgrenze (#3624)", async () => {
    // Beleg vom November 2022, je 10.000,00 € im Dezember 2022 und Januar 2023 bezahlt. Dazu zehn Homeoffice-Tage im
    // März 2023 (60,00 €), die 2023 noch in derselben Zeile E6003101 stehen.
    const id = await azBeleg("2022-11-10", [
      { category: "arbeitszimmer", ownAccountId: null, taxRate: 0, net: 333_333, description: "Miete November", parentId: null },
      { category: "privatentnahme", ownAccountId: null, taxRate: 0, net: 1_666_667, description: "", parentId: 1 },
    ]);
    await importRows([
      ["01.12.22", "-10000,00"],
      ["15.01.23", "-10000,00"],
    ]);
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2022-12-01"), documentId: id, amount: -1_000_000 });
    await bank.allocate(actor, { kind: "document", transactionId: await txAm("2023-01-15"), documentId: id, amount: -1_000_000 });
    await pauschalen.createPauschale(actor, { art: "homeoffice", month: "2023-03", tage: 10 }, "2026-01-15");

    const euer = await annual.euerYear(2023);
    expect(euer.figures.arbeitszimmer).toBe(166_666);
    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2023))!;
    expect(zeilen(a).map((z) => [z.datum, z.betrieblich])).toEqual([["2023-01-15", 166_666]]);
    expect(a.euerAufwendungen).toBe(172_666);
    expect(a.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([
      "Abgleich mit der Anlage EÜR: Die Zeilen dieses Blattes ergeben 1.666,66\u00a0€, die Zeile E6003101 ohne Jahrespauschale 1.726,66\u00a0€. " +
        "Darin steckt die verbleibende Tagespauschale von 60,00\u00a0€: Für 2023 führt die Anlage EÜR sie in derselben Zeile E6003101, weil es dafür noch kein eigenes Feld gab.",
    ]);
  }, 30_000);

  it("11. „Bezahlt am“ im selben Monat: privat bezahlter Arbeitszimmer-Beleg steht nur am Zahltag (#3709)", async () => {
    // Belegbuchung (01.06., 4288/1800 an 1600) und Belegzahlung (15.06., 1600 an 1890) tragen beide die Beleg-ID
    // (zielVon, euer-journal.ts:123). Das Blatt darf die Belegbuchung nicht als Zahlungsereignis lesen — sonst stünden
    // dort −Betrag am Belegdatum und +Betrag am Zahltag und die Summe wäre 0.
    const id = await azBeleg(
      "2026-06-01",
      [{ category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete Juni", parentId: null }],
      "privat",
      "2026-06-15",
    );
    const buchungen = await sql<{ source_type: string; date: string }[]>`
      select source_type, date::text as date from journal_entries order by date, source_type`;
    expect(buchungen).toEqual([
      { source_type: "document", date: "2026-06-01" },
      { source_type: "belegzahlung", date: "2026-06-15" },
    ]);
    const euer = await annual.euerYear(2026);
    expect(euer.figures.arbeitszimmer).toBe(10_000);

    const a = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(a.kopf.zeilen).toBe(1);
    expect(a.halbjahre[0]!.monate.map((m) => [m.name, m.zeilen.length])).toEqual([["Juni", 1]]);
    expect(a.ohneZahlung).toEqual([]);
    const rows = zeilen(a);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      referenz: "az-zahlung-1.jpg",
      datum: "2026-06-15",
      betrieblich: 10_000,
      netto: 10_000,
      steuer: 1_900,
      brutto: 11_900,
      privat: 0,
    });
    // Blatt-Summe und Zeile E6003101 stimmen überein, der Abgleich schweigt
    expect(rows.reduce((summe, z) => summe + z.betrieblich, 0)).toBe(euer.figures.arbeitszimmer);
    expect(a.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([]);
    expect(id).toBeTruthy();
  }, 30_000);

  it("12. „Bezahlt am“ im Folgejahr: 2026 steht der Beleg unter „Ohne Zahlung“, 2027 am Zahltag (#3709)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-05T12:00:00Z") });
    const id = await azBeleg(
      "2026-12-28",
      [{ category: "arbeitszimmer", ownAccountId: null, taxRate: 1900, net: 10_000, description: "Miete Dezember", parentId: null }],
      "privat",
      "2027-01-04",
    );
    expect((await annual.euerYear(2026)).figures.arbeitszimmer ?? 0).toBe(0);
    expect((await annual.euerYear(2027)).figures.arbeitszimmer).toBe(10_000);

    const vorjahr = (await aufstellung.arbeitszimmerAufstellungJahr(2026))!;
    expect(vorjahr.kopf.zeilen).toBe(0);
    expect(vorjahr.kopf.zeitraum).toBeNull();
    expect(vorjahr.halbjahre.every((h) => h.monate.length === 0)).toBe(true);
    expect(vorjahr.ohneZahlung).toHaveLength(1);
    expect(vorjahr.ohneZahlung[0]).toMatchObject({ referenz: "az-zahlung-1.jpg", datum: null, betrieblich: 10_000 });
    expect(vorjahr.zusammenfassung.gesamt).toBe(0);

    const folgejahr = (await aufstellung.arbeitszimmerAufstellungJahr(2027))!;
    expect(folgejahr.kopf.zeilen).toBe(1);
    expect(folgejahr.halbjahre[0]!.monate.map((m) => [m.name, m.zeilen.length])).toEqual([["Januar", 1]]);
    expect(folgejahr.ohneZahlung).toEqual([]);
    expect(zeilen(folgejahr)).toHaveLength(1);
    expect(zeilen(folgejahr)[0]).toMatchObject({ referenz: "az-zahlung-1.jpg", datum: "2027-01-04", betrieblich: 10_000 });
    expect(zeilen(folgejahr).reduce((summe, z) => summe + z.betrieblich, 0)).toBe(10_000);
    expect(id).toBeTruthy();
  }, 30_000);

  it("13. Abgleich: eine Kostendifferenz wird neutral genannt, ohne sie als Rundungsbetrag zu behaupten (#3709)", async () => {
    // Künstlicher Zustand wie `arbeitszimmer-aufstellung.test.ts:477–505`: eine direkt gebuchte Arbeitszimmer-Zeile nur
    // in der offenen Transaktion. Das Blatt liest über `q` (hier die Transaktion) und sieht sie, die Anlage EÜR liest den
    // festgeschriebenen Stand der Datenbank und nicht. So entsteht eine Kostendifferenz ohne Ratenzahlung — genau der
    // Fall, in dem der alte Satz „ein Rundungsbetrag“ die Ursache falsch behauptete.
    const a = await mitAkteur(actor, async (tx) => {
      const [entry] = await tx
        .insert(database.schema.journalEntries)
        .values({
          date: "2026-06-15",
          description: "Erfundene Buchung",
          sourceType: "manuell",
          sourceId: randomUUID(),
          kontenrahmen: "SKR03",
        })
        .returning({ id: database.schema.journalEntries.id });
      await tx.insert(database.schema.journalLines).values([
        { entryId: entry!.id, account: "4288", debit: 10_000, credit: 0 },
        { entryId: entry!.id, account: "1200", debit: 0, credit: 10_000 },
      ]);
      // Festschreiben erst nach den Zeilen (0058_sperren_audit.sql) und vor dem Commit (0065_hauptbuch_sperren.sql)
      await tx.execute(query`update journal_entries set locked_at = now() where id = ${entry!.id}`);
      return (await aufstellung.arbeitszimmerAufstellungJahr(2026, tx))!;
    });
    expect(zeilen(a).map((z) => [z.datum, z.betrieblich])).toEqual([["2026-06-15", 10_000]]);
    expect(a.hinweise.filter((h) => h.startsWith("Abgleich mit der Anlage EÜR"))).toEqual([
      "Abgleich mit der Anlage EÜR: Die Zeilen dieses Blattes ergeben 100,00\u00a0€, die Zeile E6003101 ohne Jahrespauschale 0,00\u00a0€. " +
        "Die Differenz beträgt 100,00\u00a0€, die Ursache ist zu prüfen. " +
        "Beide Werte stammen aus demselben EÜR-Lauf.",
    ]);
  }, 30_000);
});
