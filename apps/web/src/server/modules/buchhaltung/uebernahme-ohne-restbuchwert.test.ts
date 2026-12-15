import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #530, aus der Doku-Prüfung in PR #3127: docs/anlagen.md rät, einen voll abgeschriebenen Firmenwagen oder ein Fahrrad,
 * das weiter privat genutzt wird, mit Restbuchwert 0 € zu übernehmen. Dann muss sich das Jahr buchen lassen. Früher hatte
 * die Eröffnungsbuchung (bookOpening in assets-buchen.ts) mit 0 € keine Zeilen, und die Festschreibung lehnte sie ab.
 */

describe.skipIf(!testDatabaseUrl)("Mit Restbuchwert 0 € übernommen, dann buchen (Postgres)", () => {
  let assets: typeof import("./assets.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate asset_depreciations, assets, journal_lines, journal_entries, vat_returns, year_closings, company, seals,
      audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'soll', 'SKR03', 'BY')`;
  });

  const bookings = async (assetId: string) =>
    sql`select year, depreciation, private_use, private_use_vat from asset_depreciations where asset_id = ${assetId} order by year`;

  it("voll abgeschriebenes E-Bike (wie fahrrad-uebernahme.test.ts): 2026 lässt sich buchen", async () => {
    // E-Bike Januar 2018, 7 Jahre: Ende 2024 voll abgeschrieben, in Haben ab 01.01.2026 mit Restbuchwert 0 €
    const bike = await assets.createAsset(actor, {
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
    expect(rad).toMatchObject({ pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 6_08 } });

    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
    expect(await bookings(bike.id)).toEqual([{ year: 2026, depreciation: 0, private_use: 0, private_use_vat: 12 * 6_08 }]);
  }, 60_000);

  it("Gegenprobe: dasselbe E-Bike mit 0,01 € Restbuchwert lässt sich buchen, die Eröffnung hat dann Zeilen", async () => {
    const bike = await assets.createAsset(actor, {
      name: "E-Bike",
      kind: "transport",
      method: "linear",
      acquisitionDate: "2018-01-15",
      cost: 8_400_00,
      usefulLifeMonths: 84,
      openingDate: "2026-01-01",
      openingBookValue: 1,
      disposalDate: null,
      note: "",
      privateUse: { vehicle: "fahrrad", listPrice: 4_080_00, vat: true, withCostDeduction: true },
    });
    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
    expect(await bookings(bike.id)).toEqual([{ year: 2026, depreciation: 1, private_use: 0, private_use_vat: 12 * 6_08 }]);
  }, 60_000);

  it("Lastenrad als GWG aus 2024 („GWG aus Vorjahren“): 2026 lässt sich buchen", async () => {
    const bike = await assets.createAsset(actor, {
      name: "Lastenrad",
      kind: "transport",
      method: "gwg",
      acquisitionDate: "2024-05-10",
      cost: 699_00,
      usefulLifeMonths: null,
      openingDate: "2026-01-01",
      openingBookValue: 0,
      disposalDate: null,
      note: "",
      // 833 € auf 800 € abgerundet: 0,8 % = 6,40 € Bemessung, 1,22 € Umsatzsteuer je Monat
      privateUse: { vehicle: "fahrrad", listPrice: 833_00, vat: true, withCostDeduction: true },
    });
    const [rad] = await assets.listAssets(2026);
    expect(rad).toMatchObject({ pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 1_22 } });

    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
    expect(await bookings(bike.id)).toEqual([{ year: 2026, depreciation: 0, private_use: 0, private_use_vat: 12 * 1_22 }]);
  }, 60_000);

  it("voll abgeschriebener Firmenwagen: 2026 lässt sich buchen (gleiche Ursache schon vor dem PR)", async () => {
    // Pkw März 2018, 6 Jahre: Ende Februar 2024 voll abgeschrieben, in Haben ab 01.01.2026 mit Restbuchwert 0 €
    const car = await assets.createAsset(actor, {
      name: "Firmenwagen",
      kind: "kfz",
      method: "linear",
      acquisitionDate: "2018-03-10",
      cost: 36_000_00,
      usefulLifeMonths: 72,
      openingDate: "2026-01-01",
      openingBookValue: 0,
      disposalDate: null,
      note: "",
      privateUse: { listPrice: 40_000_00, drive: "verbrenner", rate: 100, vat: true },
    });
    // 1 % von 40.000 € = 400 € Entnahme; 320 € Bemessung, 60,80 € Umsatzsteuer je Monat
    const [pkw] = await assets.listAssets(2026);
    expect(pkw).toMatchObject({ pending: true, privateUseYear: { withdrawal: 12 * 400_00, vatBase: 12 * 320_00, vat: 12 * 60_80 } });

    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
    expect(await bookings(car.id)).toEqual([{ year: 2026, depreciation: 0, private_use: 12 * 400_00, private_use_vat: 12 * 60_80 }]);
  }, 60_000);
});
