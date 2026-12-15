import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #530, aus dem TDD-Review in PR #3127: Mit Restbuchwert 0 € bucht bookOpening keine Eröffnung, opening_entry_id bleibt
 * leer. Gesperrt ist die Anlage dann über asset_depreciations: Sperre in App und Trigger, Löschen, Siegel,
 * Integritätsprüfung, Folgejahr; und ein Jahr ohne Zeile davor.
 */

describe.skipIf(!testDatabaseUrl)("Mit 0 € übernommen, Sperre und Folgejahre (Postgres)", () => {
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
  });

  const eBike = (openingDate: string) => ({
    name: "E-Bike",
    kind: "transport" as const,
    method: "linear" as const,
    acquisitionDate: "2018-01-15",
    cost: 8_400_00,
    usefulLifeMonths: 84,
    openingDate,
    openingBookValue: 0,
    disposalDate: null,
    note: "",
    privateUse: { vehicle: "fahrrad" as const, listPrice: 4_080_00, vat: true, withCostDeduction: true },
  });

  it("Jahr ohne Zeile (Kleinunternehmer 2025), dann 2026 und 2027 gebucht: gesperrt, versiegelt, ohne Eröffnung", async () => {
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, kleinunternehmer)
      values (1, 'Testfirma', 'soll', 'SKR04', 'BY', true)`;
    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2026-01-01'`;
    const bike = await assets.createAsset(actor, eBike("2025-01-01"));

    // 2025: als Kleinunternehmer nichts zu buchen, die Anlage bleibt offen änderbar
    const [im2025] = await assets.listAssets(2025);
    expect(im2025).toMatchObject({ pending: false, editable: true });
    await expect(assets.bookDepreciation(actor, 2025, "2025-12-15")).rejects.toThrow("Für 2025 ist keine AfA (mehr) zu buchen.");

    await expect(assets.bookDepreciation(actor, 2026, "2026-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });
    await expect(assets.bookDepreciation(actor, 2027, "2027-12-15")).resolves.toEqual({ booked: 1, vehicles: 0 });

    const [row] = await sql`select opening_entry_id from assets where id = ${bike.id}`;
    expect(row!.opening_entry_id).toBeNull();
    expect(await sql`select description from journal_entries where description like 'Eröffnung Anlage%'`).toEqual([]);
    // 12 Monate je Jahr: 1800/4639 an 3790/4645 und 3806, je Monat ein Eintrag
    expect((await sql`select count(*)::int as n from journal_entries where source_id = ${bike.id}`)[0]!.n).toBe(24);

    const [im2026] = await assets.listAssets(2026);
    expect(im2026).toMatchObject({ pending: false, editable: false, bookedYears: [2026, 2027] });
    expect((await sql`select count(*)::int as n from seals where table_name = 'assets' and row_id = ${bike.id}`)[0]!.n).toBe(1);
    expect(await sql`select * from haben_integrity_problems(100) where tabelle in ('assets', 'asset_depreciations')`).toEqual([]);

    // Sperre in der App und im Trigger
    await expect(assets.updateAsset(actor, bike.id, { name: "E-Bike", openingBookValue: 500_00 })).resolves.toMatchObject({ openingBookValue: 0 });
    await expect(
      assets.updateAsset(actor, bike.id, { name: "E-Bike", privateUse: { ...eBike("2025-01-01").privateUse, listPrice: 3_000_00 } }),
    ).rejects.toThrow("die Privatnutzung lässt sich nicht mehr ändern");
    await expect(sql`update assets set opening_book_value = 500 where id = ${bike.id}`).rejects.toThrow("Berechnungsgrundlagen sind unveränderlich");
    await expect(sql`update assets set opening_date = '2024-01-01' where id = ${bike.id}`).rejects.toThrow("Berechnungsgrundlagen sind unveränderlich");
    await expect(assets.deleteAsset(actor, bike.id)).rejects.toThrow("schon gebucht");
    await expect(sql`delete from assets where id = ${bike.id}`).rejects.toThrow("kann nicht gelöscht werden");
  }, 60_000);
});
