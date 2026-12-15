import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * #530, Gegenprobe zu export-bookings.ts (aus dem Review in PR #3127): Das Anlagenverzeichnis im Jahresarchiv zeigt beim Fahrrad
 * den Satz 0 %, die Preisempfehlung, keine Entnahme und die Umsatzsteuer des Jahres.
 */

describe.skipIf(!testDatabaseUrl)("Fahrrad im Anlagenverzeichnis des Jahresarchivs (Postgres)", () => {
  let assets: typeof import("../buchhaltung/assets.ts");
  let bookings: typeof import("./export-bookings.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("../buchhaltung/assets.ts");
    bookings = await import("./export-bookings.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("Satz 0 %, Preisempfehlung, Entnahme 0, Umsatzsteuer 12 × 6,08 €", async () => {
    await leeren(sql)`truncate asset_depreciations, assets, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'soll', 'SKR03', 'BY')`;
    await assets.createAsset(actor, {
      name: "E-Bike",
      kind: "transport",
      method: "linear",
      acquisitionDate: "2025-01-15",
      cost: 8_400_00,
      usefulLifeMonths: 84,
      openingDate: "2026-01-01",
      openingBookValue: 7_200_00,
      disposalDate: null,
      note: "",
      privateUse: { vehicle: "fahrrad", listPrice: 4_080_00, vat: true, withCostDeduction: true },
    });

    let content: Uint8Array | null = null;
    for await (const file of bookings.bookingFiles(2026, false)) if (file.path === "anlagen/anlagenverzeichnis.csv") content = file.content as Uint8Array;
    const [header, ...rows] = new TextDecoder()
      .decode(content!)
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n")
      .map((l) => l.split(";"));
    const row = rows.find((r) => r[0] === "E-Bike")!;
    const spalte = (name: string) => row[header!.indexOf(name)];
    expect({
      satz: spalte("Privatnutzung Satz"),
      preis: spalte("Bruttolistenpreis"),
      entnahme: spalte("Privatnutzung Entnahme"),
      ust: spalte("Privatnutzung Umsatzsteuer"),
    }).toEqual({ satz: "0 %", preis: "4080,00", entnahme: "0,00", ust: "72,96" });
  }, 60_000);
});
