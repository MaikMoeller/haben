import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Letzte Kündigungstage laufender Verträge (#4050) im MCP-Zugang: `fristen` nennt sie mit ihrer Art, die Übersicht (auch die der
 * REST-API) lässt sie aus, weil dort nichts sie von einer Steuerfrist unterscheidet. Erfundene Daten.
 */

const HEUTE = "2026-12-26";

describe.skipIf(!testDatabaseUrl)("MCP: Vertragsfristen (Postgres, #4050)", () => {
  let sql: postgres.Sql;
  let tools: typeof import("./tools.ts");
  let stand: typeof import("./stand.ts");
  let id: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    tools = await import("./tools.ts");
    stand = await import("./stand.ts");
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    // Letzter Kündigungstag am 31.12.2026, also vor jeder Steuerfrist
    [{ id }] = (await sql`insert into recurring_documents (name, status, supplier_name, amounts, recurrence, anchor_day, next_date, sha256, filename, mime_type,
        size, min_term_end, renewal_months, notice_period)
      values ('Buchhaltungssoftware', 'aktiv', 'Cloudwerk GmbH', '[{"taxRate":1900,"net":49412,"tax":9388,"category":"software"}]', 'P1Y', 1, '2027-04-01',
        ${"b".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1, '2027-03-31', 12, 'P3M') returning id`) as unknown as [{ id: string }];
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("fristen nennt den Kündigungstag mit eigener Art, Vertrag und Lieferant", async () => {
    const fristen = (await tools.MCP_TOOLS.find((t) => t.name === "fristen")!.run({ alle: false } as never, { today: HEUTE })) as { art: string }[];
    expect(fristen.filter((f) => f.art === "vertrag")).toEqual([
      {
        datum: "2026-12-31",
        art: "vertrag",
        titel: "Letzter Kündigungstag für Buchhaltungssoftware",
        detail: "Cloudwerk GmbH, Vertragsende 31.03.2027, sonst Verlängerung um 12 Monate",
        status: "offen",
        ueberfaellig: false,
        link: `http://localhost:3000/dauerbelege/${id}`,
      },
    ]);
  });

  it("die nächsten Fristen der Übersicht bleiben die beim Finanzamt", async () => {
    const { naechsteFristen } = await stand.ladeStand(HEUTE);
    expect(naechsteFristen.length).toBeGreaterThan(0);
    expect(JSON.stringify(naechsteFristen)).not.toContain("Kündigungstag");
  });
});
