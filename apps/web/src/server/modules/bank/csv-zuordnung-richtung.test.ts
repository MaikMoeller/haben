import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type BankCsvMapping, initialMapping, parseMappedStatement, readBankCsv } from "@haben/import";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Erfundener Kartenexport: Betrag ohne Vorzeichen, Richtung in „CdtDbtInd“ (#521) */
const karte = {
  bytes: new Uint8Array(readFileSync(new URL("../../../../../../packages/import/test-fixtures/kreditkarte-richtung.csv", import.meta.url))),
  filename: "karte.csv",
};
/** Erfundener Export, der Ausgaben ohne Minus schreibt */
const ohneMinus = {
  bytes: new TextEncoder().encode("Datum;Betrag;Zweck\n01.10.2026;12,50;Einkauf\n02.10.2026;-7,00;Erstattung\n"),
  filename: "ohne-minus.csv",
};

function vorschlag(datei: { bytes: Uint8Array }): BankCsvMapping {
  const csv = readBankCsv(datei.bytes);
  if ("error" in csv) throw new Error(csv.error);
  return initialMapping(csv.records, null).mapping;
}

describe.skipIf(!testDatabaseUrl)("Bank-CSV mit Richtungsspalte oder umgekehrtem Vorzeichen (Postgres, #521)", () => {
  let bank: typeof import("./index.ts");
  let zuordnung: typeof import("./csv-zuordnung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    zuordnung = await import("./csv-zuordnung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, bank_accounts cascade`;
  });

  const kreditkarte = () => bank.createAccount(actor, { name: "Firmenkarte", iban: "", purpose: "kreditkarte" });
  /** Wie aus dem Dialog: JSON und csvZuordnungSchema */
  const importieren = (datei: typeof karte, accountId: string, mapping: unknown) =>
    zuordnung.importCsvZuordnung(actor, datei, zuordnung.csvZuordnungSchema.parse(JSON.parse(JSON.stringify({ accountId, headerRow: 0, mapping }))));
  const betraege = async () => (await sql`select amount from bank_transactions order by booking_date, amount`).map((t) => t.amount);
  const gespeichert = async (id: string) => (await sql`select csv_mapping from bank_accounts where id = ${id}`)[0]!.csv_mapping as BankCsvMapping;
  const mitTag = (mapping: BankCsvMapping, spalte: string): BankCsvMapping => ({
    ...mapping,
    columns: { ...mapping.columns, bookingDate: mapping.header.indexOf(spalte) },
  });

  it("liest Ausgaben und Erstattung der Karte nach der Richtung und den nächsten Export ohne Rückfrage und ohne Dubletten", async () => {
    const konto = await kreditkarte();
    const mapping = mitTag(vorschlag(karte), "TxDt");
    const result = await importieren(karte, konto.id, mapping);
    expect(result).toMatchObject({ added: 3, skipped: 0, zuordnungGespeichert: true });
    expect(result.warnings).toEqual(["Zeile 5 nicht übernommen: Die Richtung fehlt."]);
    expect(await sql`select booking_date::text as tag, amount from bank_transactions order by booking_date`).toEqual([
      { tag: "2025-12-30", amount: -11900 },
      { tag: "2026-01-05", amount: 4000 },
      { tag: "2026-01-08", amount: -2990 },
    ]);
    expect((await gespeichert(konto.id)).columns.direction).toBe(6);
    expect(await zuordnung.importStatementFile(actor, { ...karte, filename: "karte-2.csv" }, konto.id)).toMatchObject({
      added: 0,
      skipped: 3,
      mitZuordnung: true,
      zuordnungGespeichert: false,
    });
  });

  it("kommt die Richtung erst nach einem Import dazu, sind nur die Ausgänge neu; danach entstehen keine weiteren", async () => {
    const konto = await kreditkarte();
    const mitRichtung = mitTag(vorschlag(karte), "TxDt");
    const ohneRichtung = { ...mitRichtung, columns: { ...mitRichtung.columns, direction: null } };
    expect(await importieren(karte, konto.id, ohneRichtung)).toMatchObject({ added: 4 });
    expect(await betraege()).toEqual([11900, 4000, 2990, 1840]);
    // Davor warnt der Dialog (changesDuplicateDetection)
    expect(await importieren(karte, konto.id, mitRichtung)).toMatchObject({ added: 2, skipped: 1, zuordnungGespeichert: true });
    expect(await betraege()).toEqual([-11900, 11900, 4000, -2990, 2990, 1840]);
    expect(await zuordnung.importStatementFile(actor, karte, konto.id)).toMatchObject({ added: 0, skipped: 3 });
  });

  it("speichert „Vorzeichen umkehren“ am Konto und wendet es auf den nächsten Export an", async () => {
    const konto = await kreditkarte();
    const mapping = { ...vorschlag(ohneMinus), invertSign: true };
    expect(await importieren(ohneMinus, konto.id, mapping)).toMatchObject({ added: 2, zuordnungGespeichert: true });
    expect(await betraege()).toEqual([-1250, 700]);
    expect((await gespeichert(konto.id)).invertSign).toBe(true);
    expect(await zuordnung.importStatementFile(actor, { ...ohneMinus, filename: "2.csv" }, konto.id)).toMatchObject({ added: 0, skipped: 2 });

    // Wieder ohne Umkehren: Die Zuordnung ist geändert, die Umsätze gelten als neu
    expect(await importieren(ohneMinus, konto.id, vorschlag(ohneMinus))).toMatchObject({ added: 2, zuordnungGespeichert: true });
    expect(await betraege()).toEqual([-1250, 1250, -700, 700]);
  });

  it.each([
    ["Richtung", { direction: 2 }, false],
    ["Vorzeichen umkehren", {}, true],
  ])("importiert Zeile für Zeile, was die Vorschau zeigt, und protokolliert die Zuordnung (%s)", async (_name, spalten, invertSign) => {
    const konto = await kreditkarte();
    const datei = {
      filename: "gemischt.csv",
      bytes: new TextEncoder().encode(
        "Datum;Betrag;S/H;Zweck\n01.10.2026;1.234,56;S;A\n02.10.2026;2.000,00;H;B\n03.10.2026;-5,00;S;C\n04.10.2026;0,00;S;D\n05.10.2026;7,00;?;E\n06.10.2026;0,99;S;F\n",
      ),
    };
    const csv = readBankCsv(datei.bytes);
    if ("error" in csv) throw new Error(csv.error);
    const mapping: BankCsvMapping = {
      header: ["Datum", "Betrag", "S/H", "Zweck"],
      columns: { bookingDate: 0, amount: 1, purpose: 3, ...spalten },
      amountFormat: "de",
      invertSign,
    };
    // So rechnet der Dialog (BankCsvZuordnung.tsx)
    const vorschau = parseMappedStatement(csv.records, 0, mapping).rows;
    const umsaetze = vorschau.flatMap(({ transaction: t }) => (t ? [{ tag: t.bookingDate, amount: t.amount, purpose: t.purpose }] : []));
    // Von Hand gelesen
    expect(umsaetze.map((t) => t.amount)).toEqual(invertSign ? [-123456, -200000, 500, -700, -99] : [-123456, 200000, -99]);

    const result = await importieren(datei, konto.id, mapping);
    expect(result.added).toBe(umsaetze.length);
    expect(await sql`select booking_date::text as tag, amount, purpose from bank_transactions order by booking_date`).toEqual(umsaetze);
    expect(result.warnings).toEqual(vorschau.filter((r) => r.errors.length > 0).map((r) => `Zeile ${r.line} nicht übernommen: ${r.errors.join(" ")}`));
    expect(result.warnings.map((w) => w.slice(0, 7))).toEqual(invertSign ? ["Zeile 5"] : ["Zeile 4", "Zeile 5", "Zeile 6"]);
    const [protokoll] = await sql`select csv_mapping from bank_imports where bank_account_id = ${konto.id}`;
    expect(protokoll!.csv_mapping).toMatchObject({ columns: { direction: invertSign ? null : 2 }, invertSign });
  });

  it("eine vorher gespeicherte Zuordnung ohne die neuen Angaben liest wie bisher und gilt nicht als geändert", async () => {
    const konto = await kreditkarte();
    const { invertSign: _, ...neu } = vorschlag(ohneMinus);
    const alt = { ...neu, columns: Object.fromEntries(Object.entries(neu.columns).filter(([key]) => key !== "direction")) };
    await sql`update bank_accounts set csv_mapping = ${JSON.stringify(alt)}::jsonb where id = ${konto.id}`;
    expect(await zuordnung.importStatementFile(actor, ohneMinus, konto.id)).toMatchObject({ added: 2, zuordnungGespeichert: false });
    expect(await betraege()).toEqual([1250, -700]);
    // Der Dialog schickt die neuen Angaben leer mit
    const ausDialog = { ...alt, columns: { ...alt.columns, direction: null }, invertSign: false };
    expect(await importieren(ohneMinus, konto.id, ausDialog)).toMatchObject({ added: 0, skipped: 2, zuordnungGespeichert: false });
  });

  it("lehnt auf dem Server ab, was sich ausschließt, und speichert dann nichts", async () => {
    const konto = await kreditkarte();
    const mapping = mitTag(vorschlag(karte), "TxDt");
    await expect(importieren(karte, konto.id, { ...mapping, invertSign: true })).rejects.toThrow("„Vorzeichen umkehren“ geht nur mit einem Betrag");
    const sollHaben = { ...mapping, columns: { ...mapping.columns, amount: null, debit: 4, credit: 3 } };
    await expect(importieren(karte, konto.id, sollHaben)).rejects.toThrow("Die Richtung gehört zum Betrag");
    expect(zuordnung.bankCsvMappingSchema.safeParse({ ...mapping, invertSign: "ja" }).success).toBe(false);
    expect(zuordnung.bankCsvMappingSchema.safeParse({ ...mapping, columns: { ...mapping.columns, direction: "CRDT" } }).success).toBe(false);
    expect(await gespeichert(konto.id)).toBeNull();
    expect(await betraege()).toEqual([]);
  });

  it("bestätigt eine Stichtagsausnahme nur mit derselben Richtung und demselben Vorzeichen", async () => {
    const konto = await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" });
    await bank.addExternalSource(actor, { accountId: konto.id, provider: "test-provider", externalAccountId: "bank", cutoverDate: "2026-10-01" });
    const auszug = { filename: "luecke.csv", bytes: new TextEncoder().encode("TagX;TextX;BetragX;R1\n2026-10-02;Telekom;10,00;S\n") };
    const basis: BankCsvMapping = { header: ["TagX", "TextX", "BetragX", "R1"], columns: { bookingDate: 0, purpose: 1, amount: 2 }, amountFormat: "de" };
    const bestaetigung = async (mapping: BankCsvMapping) => (await importieren(auszug, konto.id, mapping)).abrufAusgelassen?.zuordnungBestaetigung;
    const ohne = await bestaetigung(basis);
    for (const geaendert of [
      { ...basis, invertSign: true },
      { ...basis, columns: { ...basis.columns, direction: 3 } },
    ]) {
      expect(await bestaetigung(geaendert)).not.toBe(ohne);
      await expect(zuordnung.importStatementFile(actor, auszug, konto.id, "trotzdem", ohne)).rejects.toThrow("Spaltenzuordnung hat sich geändert");
    }
    expect(await betraege()).toEqual([]);
  });

  it("nimmt die Bestätigung zum Abrufstichtag auch an, wenn am Konto noch eine Zuordnung ohne die neuen Angaben steht", async () => {
    const konto = await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" });
    await bank.addExternalSource(actor, { accountId: konto.id, provider: "test-provider", externalAccountId: "bank", cutoverDate: "2026-10-01" });
    const alt: BankCsvMapping = { header: ["TagX", "TextX", "BetragX"], columns: { bookingDate: 0, purpose: 1, amount: 2 }, amountFormat: "de" };
    await sql`update bank_accounts set csv_mapping = ${JSON.stringify(alt)}::jsonb where id = ${konto.id}`;
    const auszug = { filename: "luecke.csv", bytes: new TextEncoder().encode("TagX;TextX;BetragX\n2026-10-02;Telekom;-10,00\n") };
    // Der Dialog schickt die neuen Angaben leer mit; am Konto bleibt die alte Zuordnung stehen
    const result = await importieren(auszug, konto.id, { ...alt, columns: { ...alt.columns, direction: null }, invertSign: false });
    expect(result).toMatchObject({ added: 0, zuordnungGespeichert: false });
    expect(await zuordnung.importStatementFile(actor, auszug, konto.id, "trotzdem", result.abrufAusgelassen?.zuordnungBestaetigung)).toMatchObject({
      added: 1,
    });
    expect(await betraege()).toEqual([-1000]);
  });
});
