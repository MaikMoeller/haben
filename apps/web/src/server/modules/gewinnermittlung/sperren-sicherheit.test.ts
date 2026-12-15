import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Sperren und konkurrierende Festschreibung beim Bilanzstart (#418)", () => {
  let sql: postgres.Sql;
  let wechsel: typeof import("./index.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    wechsel = await import("./index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions, year_closings, annual_submissions, bank_accounts, assets, cash_entries, journal_lines, journal_entries, company cascade`;
    await sql`insert into company(id,name,rechtsform,kontenrahmen) values(1,'Musterbetrieb','einzelunternehmen','SKR03')`;
  });
  async function start() {
    const e = await wechsel.bilanzEntwurf({ year: 2027, kind: "direkt" }, "2028-03-01");
    return { year: 2027, kind: "direkt" as const, stand: e.stand, balances: [], corrections: [], bestaetigt: true as const };
  }
  it("leere Eröffnung lässt keine spätere Umdeutung durch Rechtsformwechsel zu", async () => {
    await wechsel.bilanzFestschreiben("angreifer", await start(), "2028-03-01");
    await expect(sql`update company set rechtsform='gbr'`).rejects.toThrow();
    await expect(sql`update company set rechtsform='gmbh'`).rejects.toThrow();
    expect(await sql`select rechtsform from company`).toEqual([{ rechtsform: "einzelunternehmen" }]);
  });
  it("parallele rückdatierte Buchung und Festschreibung können nicht gemeinsam gelingen", async () => {
    const data = await start();
    const { withActor } = await import("../../db/actor.ts");
    const ledger = await import("../buchhaltung/index.ts");
    const results = await Promise.allSettled([
      wechsel.bilanzFestschreiben("angreifer:start", data, "2028-03-01"),
      withActor("angreifer:buchung", async (tx) =>
        ledger.post(tx, await ledger.openBooks(tx), {
          date: "2026-12-31",
          description: "Buchung im Rennen",
          sourceType: "manuell",
          sourceId: crypto.randomUUID(),
          lines: [
            { account: "1200", debit: 100, credit: 0, taxCode: null },
            { account: "8400", debit: 0, credit: 100, taxCode: null },
          ],
        }),
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const [count] = await sql`select (select count(*) from accounting_transitions)+(select count(*) from journal_entries where date='2026-12-31') as count`;
    expect(Number(count!.count)).toBe(1);
  });
  it("Ereignis bleibt bei Manipulationen von Beständen und Korrekturen unverändert", async () => {
    await wechsel.bilanzFestschreiben("angreifer", await start(), "2028-03-01");
    await expect(sql`update accounting_transitions set balances='[{"account":"1200","saldo":999999}]'`).rejects.toThrow();
    await expect(sql`update accounting_transitions set corrections='[{"betrag":-999999}]'`).rejects.toThrow();
    await expect(sql`delete from accounting_transitions`).rejects.toThrow();
    await expect(sql`truncate accounting_transitions`).rejects.toThrow();
    expect(await sql`select balances,corrections from accounting_transitions`).toEqual([{ balances: [], corrections: [] }]);
  });
});
