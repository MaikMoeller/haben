import { ACCOUNTS, paymentProviderAccount, type Kontenrahmen, type PostingLine, type Versteuerung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { turnoverFixtures } from "../../../test-fixtures/gesamtumsatz.ts";

// Importierte und frei gebuchte Buchungen auf Konten, die Geld führen (#3802): Kreditkartenabrechnung (SKR03 1730,
// SKR04 3610) und Verrechnungskonten (1361 bis 1369, 1461 bis 1469) zählen wie die Bank. Alle Beträge sind erfunden.
describe.skipIf(!testDatabaseUrl)("Gesamtumsatz: Geldkonten freier Buchungen (Postgres, #3802)", () => {
  let sql: postgres.Sql;
  let read: typeof import("./gesamtumsatz.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    read = await import("./gesamtumsatz.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  const zeile = (account: string, debit: number, credit: number): PostingLine => ({ account, debit, credit, taxCode: null });

  async function gesamtumsatz(mode: Versteuerung, kr: Kontenrahmen, sourceType: "import" | "manuell", lines: PostingLine[]) {
    const f = await turnoverFixtures(sql, mode, kr);
    await f.journal(sourceType, crypto.randomUUID(), lines, "2026-10-15");
    return read.gesamtumsatzForYear(2026);
  }

  // Postbank und Nebenkasse nach dem DATEV-Kontenrahmen 2026 (Art.-Nr. 11174 bzw. 11175)
  for (const [mode, kr, sourceType, postbank, nebenkasse] of [
    ["ist", "SKR03", "import", "1100", "1010"],
    ["soll", "SKR04", "manuell", "1700", "1610"],
  ] as const) {
    const a = ACCOUNTS[kr];
    const erloes = a.erloese[1900];
    const konten = [a.bank, postbank, nebenkasse, a.kreditkartenabrechnung, paymentProviderAccount(kr, 1), paymentProviderAccount(kr, 9)];

    it.each(konten)(`${kr}/${mode}, ${sourceType}: Erlös auf %s nennt den vereinnahmten Betrag`, async (konto) => {
      const result = await gesamtumsatz(mode, kr, sourceType, [zeile(konto, 11_900, 0), zeile(erloes, 0, 11_900)]);
      expect(result.items).toEqual([expect.objectContaining({ gross: 11_900, decision: "unknown" })]);
    });

    it.each(konten)(`${kr}/${mode}, ${sourceType}: Umbuchung zwischen %s und Geldtransit ist kein Umsatz`, async (konto) => {
      const result = await gesamtumsatz(mode, kr, sourceType, [zeile(konto, 11_900, 0), zeile(a.geldtransit, 0, 11_900)]);
      expect(result).toMatchObject({ items: [], complete: true });
    });
  }
});
