import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Was „AfA … buchen“ im Jahr bucht und ob es jetzt geht: für die Rückfrage auf Anlagen und Jahreserklärung (#2884) */
describe.skipIf(!testDatabaseUrl)("afaBuchenStand (Postgres, #2884)", () => {
  let assets: typeof import("./assets.ts");
  let vehicles: typeof import("./leased-vehicles.ts");
  let auswertung: typeof import("./assets-auswertung.ts");
  let annual: typeof import("../jahreserklaerung/annual.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
    vehicles = await import("./leased-vehicles.ts");
    auswertung = await import("./assets-auswertung.ts");
    annual = await import("../jahreserklaerung/annual.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate leased_vehicle_years, leased_vehicles, asset_depreciations, assets, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform) values (1, 'Testfirma', 'ist', 'SKR03', 'BY', 'einzelunternehmen')`;
  });

  // Übernommen mit Restbuchwert: 72 Monate ab Januar 2024, ab 2026 noch 48 Monate zu je 50.000 Cent
  const takeover = {
    name: "Werkzeugwagen",
    kind: "sonstiges" as const,
    method: "linear" as const,
    acquisitionDate: "2024-01-10",
    cost: 3_600_000,
    usefulLifeMonths: 72,
    openingDate: "2026-01-01",
    openingBookValue: 2_400_000,
    disposalDate: null,
    note: "",
  };

  // Angeschafft im Januar 2025, ab 2026 in Haben: 48 Monate Rest, 2026 also 12 × 20.000 Cent
  const neu = { ...takeover, name: "Maschine", acquisitionDate: "2025-01-10", cost: 1_200_000, usefulLifeMonths: 60, openingBookValue: 960_000 };

  const leasingwagen = {
    name: "Leasingwagen",
    listPrice: 8_000_000,
    drive: "elektro" as const,
    rate: 25 as const,
    vat: true,
    leaseStart: "2026-03-01",
    openingDate: null,
    leaseEnd: null,
    note: "",
  };

  it("nennt Zahl und Summe der offenen AfA und lässt sich ab dem 1. Dezember buchen", async () => {
    await assets.createAsset(actor, takeover);
    await assets.createAsset(actor, { ...takeover, name: "Prüfkoffer", cost: 720_000, openingBookValue: 480_000 });

    expect(await auswertung.afaBuchenStand(2026, "2026-12-01")).toEqual({
      jahr: 2026,
      anlagen: 2,
      summe: 720_000,
      restbuchwert: 0,
      fahrzeuge: [],
      buchbar: true,
    });
    expect((await auswertung.afaBuchenStand(2026, "2026-11-30")).buchbar).toBe(false);
  });

  it("zählt die Sonder-AfA in die Summe", async () => {
    const asset = await assets.createAsset(actor, neu);
    await assets.updateAsset(actor, asset.id, { name: "Maschine", specialDepreciation: [{ year: 2026, amount: 200_000 }] });

    expect((await auswertung.afaBuchenStand(2026, "2026-12-05")).summe).toBe(440_000);
  });

  it("lässt sich nicht buchen, solange im Vorjahr AfA offen ist, und danach schon", async () => {
    await assets.createAsset(actor, { ...takeover, openingDate: "2025-01-01", openingBookValue: 3_000_000 });

    expect(await auswertung.afaBuchenStand(2026, "2026-12-05")).toMatchObject({ anlagen: 1, buchbar: false });
    await assets.bookDepreciation(actor, 2025, "2026-12-05");
    expect(await auswertung.afaBuchenStand(2026, "2026-12-05")).toMatchObject({ anlagen: 1, summe: 600_000, buchbar: true });
  });

  it("lässt sich nicht buchen, wenn ein Jahr vor dem Vorjahr offen ist, wie bookDepreciation", async () => {
    // Der Laptop ist 2024 voll abgeschrieben und hat 2025 nichts mehr zu buchen; seine AfA 2024 fehlt
    await assets.createAsset(actor, {
      ...takeover,
      name: "Laptop",
      acquisitionDate: "2023-07-01",
      cost: 150_000,
      usefulLifeMonths: 18,
      openingDate: "2024-01-01",
      openingBookValue: 100_000,
    });
    await assets.createAsset(actor, neu);

    await expect(assets.bookDepreciation(actor, 2026, "2026-12-05")).rejects.toThrow("Zuerst die AfA früherer Jahre buchen: Laptop (2024)");
    expect(await auswertung.afaBuchenStand(2026, "2026-12-05")).toMatchObject({ anlagen: 1, buchbar: false });
  });

  it("nennt offene Fahrzeuge mit Namen und sperrt, solange ihre Privatnutzung im Vorjahr offen ist", async () => {
    await vehicles.createLeasedVehicle(actor, leasingwagen);
    expect(await auswertung.afaBuchenStand(2026, "2026-12-05")).toMatchObject({ anlagen: 0, fahrzeuge: ["Leasingwagen"], buchbar: true });
    expect((await annual.annualOverview(2026, "2026-12-05")).euer.afaBuchen).toMatchObject({ anlagen: 0, fahrzeuge: ["Leasingwagen"] });

    await vehicles.createLeasedVehicle(actor, { ...leasingwagen, name: "Vorjahreswagen", leaseStart: "2025-03-01" });
    expect((await auswertung.afaBuchenStand(2026, "2026-12-05")).buchbar).toBe(false);
    await expect(assets.bookDepreciation(actor, 2026, "2026-12-05")).rejects.toThrow("Zuerst");
  });

  it("ist nach dem Buchen leer", async () => {
    await assets.createAsset(actor, takeover);
    await assets.bookDepreciation(actor, 2026, "2026-12-05");

    expect(await auswertung.afaBuchenStand(2026, "2026-12-05")).toMatchObject({ anlagen: 0, summe: 0, fahrzeuge: [] });
  });
});
