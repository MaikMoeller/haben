import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #530 (aus der Doku-Prüfung in PR #3127): Ein voll abgeschriebenes, weiter privat genutztes Fahrrad hat Umsatzsteuer auf
 * die Privatnutzung, und die rechnet Haben nur für eine Anlage im Verzeichnis. Übernommen mit Restbuchwert 0 € steht sie
 * in Kz 81 und ist zu buchen (docs/anlagen.md, „Übernahme aus einer anderen Buchhaltung“).
 */

describe.skipIf(!testDatabaseUrl)("Voll abgeschriebenes Fahrrad übernehmen (Postgres)", () => {
  let assets: typeof import("./assets.ts");
  let auswertung: typeof import("./assets-auswertung.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
    auswertung = await import("./assets-auswertung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("mit Restbuchwert 0 € übernommen: keine AfA, aber Umsatzsteuer auf die Privatnutzung in Kz 81", async () => {
    await leeren(sql)`truncate asset_depreciations, assets, journal_lines, journal_entries, vat_returns, year_closings, company, seals,
      audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'soll', 'SKR03', 'BY')`;

    // E-Bike Januar 2018, 7 Jahre: Ende 2024 voll abgeschrieben, in Haben ab 01.01.2026 mit Restbuchwert 0 €
    await assets.createAsset(actor, {
      name: "E-Bike",
      kind: "transport",
      method: "linear",
      acquisitionDate: "2018-01-15",
      cost: 8_400_00,
      usefulLifeMonths: 84,
      openingDate: "2026-01-01",
      openingBookValue: 0,
      disposalDate: null,
      note: "",
      privateUse: { vehicle: "fahrrad", listPrice: 4_080_00, vat: true, withCostDeduction: true },
    });

    const [rad] = await assets.listAssets(2026);
    expect(rad).toMatchObject({ year: { depreciation: 0, closing: 0 }, pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 6_08 } });
    expect(await auswertung.privateUseForMonth(2026, 1)).toEqual([expect.objectContaining({ name: "E-Bike", base: 32_00, tax: 6_08 })]);
  }, 60_000);
});
