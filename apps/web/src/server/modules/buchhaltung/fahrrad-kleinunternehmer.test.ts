import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #530: Fahrrad mit Privatnutzung, voll abgeschrieben, ein ganzes Jahr als Kleinunternehmer dazwischen. In dem Jahr gibt
 * es weder AfA noch Umsatzsteuer, also nichts zu buchen; das Jahr danach muss sich buchen lassen. Früher rechnete die
 * Prüfung auf fehlende frühere Jahre ohne deren Kleinunternehmer-Status und verlangte 2025 (Review in PR #3127).
 */

describe.skipIf(!testDatabaseUrl)("Fahrrad nach einem Jahr als Kleinunternehmer ohne AfA (Postgres)", () => {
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

  it("2026 lässt sich buchen, obwohl 2025 als Kleinunternehmer ohne AfA nichts zu buchen war", async () => {
    await leeren(sql)`truncate asset_depreciations, assets, document_cancellations, write_offs, allocations, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, document_splits, document_amounts, documents, vat_returns, year_closings, company, seals,
      audit_log, audit_chain cascade`;
    // Kleinunternehmer bis Ende 2025, regelbesteuert ab 01.01.2026 (wie kleinunternehmerBisJuni2025 in transportmittel.test.ts)
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, kleinunternehmer)
      values (1, 'Testfirma', 'soll', 'SKR03', 'BY', true)`;
    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2026-01-01'`;

    // E-Bike Januar 2018 für 8.400 €, 7 Jahre: 100 € AfA im Monat bis Dezember 2024; in Haben seit 01.01.2024
    await assets.createAsset(actor, {
      name: "E-Bike",
      kind: "transport",
      method: "linear",
      acquisitionDate: "2018-01-15",
      cost: 8_400_00,
      usefulLifeMonths: 84,
      openingDate: "2024-01-01",
      openingBookValue: 1_200_00,
      disposalDate: null,
      note: "",
      privateUse: { vehicle: "fahrrad", listPrice: 4_080_00, vat: true, withCostDeduction: true },
    });
    await assets.bookDepreciation(actor, 2024, "2024-12-15");

    // 2025: keine AfA mehr, als Kleinunternehmer keine Umsatzsteuer; nichts offen
    const [im2025] = await assets.listAssets(2025);
    expect(im2025).toMatchObject({ year: null, pending: false, privateUseYear: { withdrawal: 0, vat: 0 } });
    await expect(assets.bookDepreciation(actor, 2025, "2025-12-15")).rejects.toThrow("Für 2025 ist keine AfA (mehr) zu buchen.");

    // 2026 regelbesteuert: je Monat 32 € Bemessung, 6,08 € Umsatzsteuer
    const [im2026] = await assets.listAssets(2026);
    expect(im2026).toMatchObject({ pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 6_08 } });
    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
  }, 60_000);
});
