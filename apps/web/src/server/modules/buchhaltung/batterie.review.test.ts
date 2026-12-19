import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * TDD-Review #3139 (#3132): Nach der ersten Buchung ist die Privatnutzung fest. Ändert jemand nur die Kapazität oder nur
 * das Jahr der Erstzulassung, muss das wie jede andere Änderung abgelehnt werden, statt still beim alten Wert zu bleiben.
 */
describe.skipIf(!testDatabaseUrl)("Batterieabschlag nach der ersten Buchung (Postgres, Review)", () => {
  let assets: typeof import("./assets.ts");
  let sql: postgres.Sql;
  const actor = "batterie-review";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate asset_depreciations, assets, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'ist', 'SKR03', 'BY')`;
  });

  const zoe = {
    name: "Renault Zoe",
    kind: "kfz" as const,
    method: "linear" as const,
    acquisitionDate: "2018-03-15",
    cost: 3_000_000,
    usefulLifeMonths: 120,
    openingDate: "2026-01-01",
    openingBookValue: 650_000,
    disposalDate: null,
    note: "",
  };
  const beispiel1 = { listPrice: 4_500_000, drive: "elektro" as const, rate: 100 as const, vat: true };
  const batterie = { capacity: 25_400, firstRegistrationYear: 2018 };

  it.each([
    ["nur die Kapazität", { capacity: 41_000, firstRegistrationYear: 2018 }],
    ["nur das Jahr der Erstzulassung", { capacity: 25_400, firstRegistrationYear: 2015 }],
  ])("lehnt nach der ersten Buchung eine geänderte Batterie ab: %s", async (_fall, anders) => {
    const car = await assets.createAsset(actor, { ...zoe, privateUse: { ...beispiel1, battery: batterie } });
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    await expect(assets.updateAsset(actor, car.id, { name: car.name, privateUse: { ...beispiel1, battery: anders } })).rejects.toThrow(
      "Für die Anlage ist schon gebucht; die Privatnutzung lässt sich nicht mehr ändern.",
    );
    // Dieselbe Batterie geht beim Umbenennen weiter durch
    const umbenannt = await assets.updateAsset(actor, car.id, { name: "Zoe", privateUse: { ...beispiel1, battery: batterie } });
    expect(umbenannt.privateUse).toHaveProperty("battery", batterie);
  });
});
