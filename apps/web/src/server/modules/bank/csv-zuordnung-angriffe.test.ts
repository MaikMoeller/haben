import { describe, expect, it } from "vitest";
import { parseMappedStatement, readBankCsv } from "@haben/import";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, umgebung } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Angriffstests zur Richtungsspalte und zu „Vorzeichen umkehren“ (#521): Angaben, die der Dialog nie schickt, und
 * feindlicher Dateiinhalt. Ein abgelehnter Import lässt nichts zurück.
 */

const KOPF = "Datum;Betrag;S/H;Zweck;Soll;Haben";
const datei = (zeilen: string[], kopf = KOPF) => ({ bytes: new TextEncoder().encode(`${kopf}\n${zeilen.join("\n")}\n`), filename: "karte.csv" });
const SPALTEN = { bookingDate: 0, amount: 1, direction: 2, purpose: 3 };
const mapping = (extra: Record<string, unknown> = {}) => ({ header: KOPF.split(";"), columns: SPALTEN, amountFormat: "de", ...extra });

describe.skipIf(!testDatabaseUrl)("Angriffe auf die Spaltenzuordnung (Postgres, #521)", () => {
  const u = umgebung();
  const modul = () => import("./csv-zuordnung.ts");
  const karte = () => u.bank.createAccount(actor, { name: "Firmenkarte", purpose: "kreditkarte" });
  const stand = async () =>
    JSON.stringify(
      await u.sql`select (select count(*) from bank_transactions) as umsaetze, (select count(*) from bank_imports) as importe,
        (select count(*) from audit_log) as protokoll, (select coalesce(jsonb_agg(csv_mapping order by id), '[]') from bank_accounts) as zuordnungen,
        (select coalesce(jsonb_agg(iban order by id), '[]') from bank_accounts) as ibans`,
    );
  /** Wie der Server: erst das Schema, dann der Import */
  const senden = async (options: unknown, d = datei(["01.10.2026;5,00;S;Kaffee;5,00;"])) => {
    const { csvZuordnungSchema, importCsvZuordnung } = await modul();
    return importCsvZuordnung(actor, d, csvZuordnungSchema.parse(options));
  };

  it("importiert und speichert nichts bei widersprüchlichen oder ungültigen Zuordnungen", async () => {
    const k = await karte();
    const vorher = await stand();
    const faelle: Record<string, unknown>[] = [
      mapping({ columns: { bookingDate: 0, direction: 2, debit: 4, credit: 5 } }),
      mapping({ columns: { ...SPALTEN, debit: 4 } }),
      mapping({ columns: { bookingDate: 0, direction: 2 } }),
      mapping({ invertSign: true }),
      mapping({ columns: { bookingDate: 0, debit: 4, credit: 5 }, invertSign: true }),
      mapping({ columns: { ...SPALTEN, direction: 1 } }),
      mapping({ columns: { ...SPALTEN, direction: 6 } }),
      mapping({ columns: { ...SPALTEN, direction: -1 } }),
      mapping({ columns: { ...SPALTEN, direction: 1.5 } }),
      mapping({ columns: { ...SPALTEN, direction: 1e308 } }),
      mapping({ columns: { ...SPALTEN, direction: "2" } }),
      mapping({ columns: { ...SPALTEN, saldo: 4 } }),
      mapping({ invertSign: "true" }),
      mapping({ invertSign: 1 }),
      mapping({ extraPurposeColumns: [2] }),
    ];
    for (const m of faelle) await expect(senden({ accountId: k.id, headerRow: 0, mapping: m }), JSON.stringify(m)).rejects.toThrow();
    await expect(senden({ accountId: "11111111-1111-4111-8111-111111111111", headerRow: 0, mapping: mapping() })).rejects.toThrow("Konto nicht gefunden");
    expect(await stand()).toBe(vorher);
  });

  it("liest weder Formeln noch Steuerzeichen als Richtung oder Betrag, ein zweites Vorzeichen ist ein Fehler", () => {
    const zeilen = [
      ...["=S", "+S", "-S", "@S", "'S", "S\u0001", "S\u202eH", "<b>S</b>", "=HYPERLINK(1)", "ſ", "ＤＢＩＴ", "x".repeat(100_000)].map(
        (r) => `01.10.2026;5,00;${r};x;;`,
      ),
      ...["=5,00", "+5,00", "-5,00", "5,00-", "5,00+", "−5,00", "@5", "(5,00)", "＋5,00", "1e9", "0", "-0"].map((b) => `01.10.2026;${b};S;x;;`),
    ];
    const csv = readBankCsv(datei([...zeilen, "01.10.2026;1,00;S;gut;;"]).bytes);
    if ("error" in csv) throw new Error(csv.error);
    const gelesen = parseMappedStatement(csv.records, 0, { ...mapping(), columns: SPALTEN } as never);
    expect(gelesen.statement!.transactions.map((t) => t.amount)).toEqual([-100]);
    expect(gelesen.rows.filter((r) => r.errors.length > 0)).toHaveLength(zeilen.length);
  });
});
