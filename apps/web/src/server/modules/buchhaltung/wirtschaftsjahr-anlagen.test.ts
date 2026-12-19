import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Anlagenverzeichnis im Wirtschaftsjahr (Refs #2880): GmbH mit Beginn Oktober, das Jahr 2026 läuft vom 01.10.2025 bis
 * 30.09.2026. Die AfA zählt die Monate im Wirtschaftsjahr (§ 7 Abs. 1 Satz 4 EStG), gebucht wird sie zum 30.09., buchbar
 * ab dem 01.09.; ein Abgang gehört zum Wirtschaftsjahr seines Tages. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Anlagen im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let assets: typeof import("./assets.ts");
  let auswertung: typeof import("./assets-auswertung.ts");
  let bwa: typeof import("./assets-bwa.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
    auswertung = await import("./assets-auswertung.ts");
    bwa = await import("./assets-bwa.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate asset_depreciations, assets, journal_lines, journal_entries, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
  }

  const linesOf = async (sourceId: string) =>
    (
      await sql`select e.date::text as date, l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${sourceId} and e.source_type = 'asset' order by e.date, e.created_at, l.debit desc, l.credit desc`
    ).map((r) => ({ ...r }));

  // Übernommener Laptop: angeschafft am 15.11.2025, 36 Monate, ab dem 01.10.2025 in Haben mit vollem Wert
  const laptop = {
    name: "Laptop",
    kind: "edv" as const,
    method: "linear" as const,
    acquisitionDate: "2025-11-15",
    cost: 1_200_000,
    usefulLifeMonths: 36,
    openingDate: "2025-11-15",
    openingBookValue: 1_200_000,
    disposalDate: null,
    note: "",
  };

  it.each([
    ["SKR03", "ist", { afa: "4830" }],
    ["SKR04", "soll", { afa: "6220" }],
  ] as const)("%s, %s: AfA für elf Monate zum 30.09., buchbar ab dem 01.09., Abgang im Oktober im Jahr 2027", async (kontenrahmen, versteuerung, k) => {
    await setup(kontenrahmen, versteuerung);
    const asset = await assets.createAsset(actor, laptop);

    const liste = await assets.listAssets(2026);
    expect(liste.find((a) => a.id === asset.id)).toMatchObject({ year: { year: 2026, depreciation: 366_667 }, pending: true });
    expect(await auswertung.pendingDepreciation("2026-08-31")).toEqual([]);
    expect(await auswertung.pendingDepreciation("2026-09-01")).toEqual([{ year: 2026, count: 1, vehicles: 0 }]);
    // Rückfrage „AfA buchen“ (#2884): buchbar ab dem letzten Monat des Wirtschaftsjahres
    expect(await auswertung.afaBuchenStand(2026, "2026-08-31")).toMatchObject({ jahr: 2026, anlagen: 1, summe: 366_667, buchbar: false });
    expect((await auswertung.afaBuchenStand(2026, "2026-09-01")).buchbar).toBe(true);

    await expect(assets.bookDepreciation(actor, 2026, "2026-08-31")).rejects.toThrow("lässt sich ab dem 1. September 2026 buchen");
    expect(await assets.bookDepreciation(actor, 2026, "2026-09-01")).toEqual({ booked: 1, vehicles: 0 });
    const zeilen = await linesOf(asset.id);
    expect(zeilen.filter((z) => z.date === "2026-09-30")).toEqual([
      { date: "2026-09-30", account: k.afa, debit: 366_667, credit: 0 },
      { date: "2026-09-30", account: asset.account, debit: 0, credit: 366_667 },
    ]);

    // Ein Abgang am 30.09.2026 läge im gebuchten Jahr, der 05.10.2026 im Jahr 2027
    await expect(assets.updateAsset(actor, asset.id, { name: "Laptop", disposalDate: "2026-09-30" })).rejects.toThrow("Für 2026 ist die AfA schon gebucht");
    await assets.updateAsset(actor, asset.id, { name: "Laptop", disposalDate: "2026-10-05" });
    const bwaJahr = await bwa.anlagenFuerBwa([2027]);
    expect(bwaJahr).toMatchObject([{ id: asset.id, jahr: 2027, beginnMonat: 10, afa: 33_333, restbuchwert: 800_000 }]);
    await assets.bookDepreciation(actor, 2027, "2027-09-01");
    expect((await linesOf(asset.id)).filter((z) => z.date === "2026-10-05").map((z) => [z.account, z.debit, z.credit])).toContainEqual([k.afa, 33_333, 0]);
  });
});
