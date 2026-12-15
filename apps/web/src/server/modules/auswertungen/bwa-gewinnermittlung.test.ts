import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("BWA am Wechsel der Gewinnermittlung (#418)", () => {
  let sql: postgres.Sql;
  let bwa: typeof import("./bwa.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    await einrichten("wechsel");
    bwa = await import("./bwa.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function einrichten(kind: "wechsel" | "direkt") {
    await leeren(sql)`truncate accounting_transitions, year_closings, journal_entries, company cascade`;
    await sql`insert into company(id,name,rechtsform) values(1,'Musterbetrieb','einzelunternehmen')`;
    if (kind === "wechsel") await sql`insert into year_closings(year) values(2026)`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const entwurf = await bilanzEntwurf({ year: 2027, kind }, "2028-03-01");
    await bilanzFestschreiben("test", { year: 2027, kind, stand: entwurf.stand, balances: [], corrections: [], bestaetigt: true }, "2028-03-01");
  }

  it("verwendet das angeforderte Jahr und unterdrückt den nicht vergleichbaren Vorjahreszeitraum", async () => {
    const vorher = await bwa.bwaBericht({ von: "2026-01-01", bis: "2026-12-31" }, "vorjahr");
    expect(vorher.kapitalgesellschaft).toBe(false);
    expect(vorher.vergleich).toEqual({ von: "2025-01-01", bis: "2025-12-31" });
    const nachher = await bwa.bwaBericht({ von: "2027-01-01", bis: "2027-12-31" }, "vorjahr");
    expect(nachher.kapitalgesellschaft).toBe(true);
    expect(nachher.vergleich).toBeNull();
    expect(nachher.vergleichKumuliert).toBeNull();
    expect(nachher.kennzahlen.vergleich).toBeNull();
    expect(nachher.zeilen.every((z) => z.vergleich === null)).toBe(true);
    expect(nachher).toHaveProperty("vergleichHinweis", expect.stringContaining("Gewinnermittlung"));
  });

  it("lehnt einen freien Zeitraum über dem Methodenwechsel ab", async () => {
    await expect(bwa.bwaBericht({ von: "2026-12-01", bis: "2027-01-31" }, "keiner")).rejects.toThrow(/Gewinnermittlung/);
  });

  it("erhält den Vergleich beim Einstieg eines bereits bilanzierenden Betriebs", async () => {
    await einrichten("direkt");
    const bericht = await bwa.bwaBericht({ von: "2027-01-01", bis: "2027-12-31" }, "vorjahr");
    expect(bericht.kapitalgesellschaft).toBe(true);
    expect(bericht.vergleich).toEqual({ von: "2026-01-01", bis: "2026-12-31" });
    expect(bericht.vergleichHinweis).toBeNull();
  });
});
