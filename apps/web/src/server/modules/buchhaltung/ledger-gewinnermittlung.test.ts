import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Bestandsvortrag nach EÜR-Wechsel (#418)", () => {
  let sql: postgres.Sql;
  let ledger: typeof import("./ledger.ts");
  beforeAll(async () => {
    sql = await setupTestDb();
    ledger = await import("./ledger.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function entry(kr: string, date: string, source: string, lines: [string, number, number][]) {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:Vortrag', true)`;
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${date}, 'Musterdaten', ${source}, gen_random_uuid(), ${kr}::kontenrahmen) returning id`;
      for (const [account, debit, credit] of lines)
        await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, ${account}, ${debit}, ${credit})`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
    });
  }

  it.each([
    ["SKR03", "0881", "1200", "8400", "1800"],
    ["SKR04", "2011", "1800", "4400", "2100"],
  ] as const)("%s: Eröffnung ersetzt EÜR-Altbestände; Folgejahr trägt Privat und Ergebnis ins Kapital", async (kr, kapital, bank, erloes, privat) => {
    await leeren(sql)`truncate accounting_transitions, year_closings, journal_lines, journal_entries, company cascade`;
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:Vortrag', true)`;
      await tx`insert into company (id, rechtsform, kontenrahmen) values (1, 'einzelunternehmen', ${kr}::kontenrahmen)`;
    });
    await entry(kr, "2026-12-01", "invoice", [
      [bank, 99_900, 0],
      [erloes, 0, 99_900],
    ]);
    await sql`insert into year_closings(year) values(2026)`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const entwurf = await bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
    await bilanzFestschreiben(
      "test",
      { year: 2027, kind: "wechsel", stand: entwurf.stand, balances: [{ account: bank, saldo: 100_000 }], corrections: [], bestaetigt: true },
      "2028-03-01",
    );
    await entry(kr, "2027-02-01", "invoice", [
      [bank, 20_000, 0],
      [erloes, 0, 20_000],
    ]);
    await entry(kr, "2027-03-01", "manuell", [
      [privat, 10_000, 0],
      [bank, 0, 10_000],
    ]);
    const alt = await ledger.saldenliste(ledger.ledgerRange({ beginnMonat: 1 }, 2026));
    expect(alt.find((r) => r.account === bank)).toMatchObject({ saldo: 99_900, vortrag: 0 });
    const erstes = await ledger.saldenliste(ledger.ledgerRange({ beginnMonat: 1 }, 2027));
    expect(erstes.find((r) => r.account === bank)).toMatchObject({ saldo: 110_000, eroeffnung: 100_000 });
    const folge = await ledger.saldenliste(ledger.ledgerRange({ beginnMonat: 1 }, 2028));
    expect(folge.map((r) => [r.account, r.saldo])).toEqual(
      [
        [kapital, -110_000],
        [bank, 110_000],
      ].sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
    expect(folge.reduce((s, r) => s + r.saldo, 0)).toBe(0);
    const { jahresBilanzen } = await import("../jahreserklaerung/bilanzen.ts");
    expect((await jahresBilanzen(2027, kr)).vorjahr).toBeNull();
    expect((await jahresBilanzen(2028, kr)).vorjahr).not.toBeNull();
  });
});
