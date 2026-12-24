import { ACCOUNTS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Der Kontenrahmen wechselt nur zum Jahreswechsel: Bestände des früheren schlägt der Entwurf nicht vor, er nennt sie daneben (#3858) */
describe.skipIf(!testDatabaseUrl)("Bilanzbeginn nach einem Wechsel des Kontenrahmens (#3858, Postgres)", () => {
  let sql: postgres.Sql;
  let wechsel: typeof import("./index.ts");
  let ledger: typeof import("../buchhaltung/index.ts");
  const HEUTE = "2026-12-23";

  beforeAll(async () => {
    sql = await setupTestDb();
    wechsel = await import("./index.ts");
    ledger = await import("../buchhaltung/index.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions, year_closings, annual_submissions, bank_accounts, assets, cash_entries, journal_lines, journal_entries, own_accounts, company cascade`;
    await sql`insert into company (id, name, rechtsform, kontenrahmen) values (1, 'Musterbetrieb', 'einzelunternehmen', 'SKR03')`;
  });

  async function buchen(date: string, soll: string, haben: string, betrag: number) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor("test:Kontenrahmen", async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Musterbuchung",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: soll, debit: betrag, credit: 0, taxCode: null },
          { account: haben, debit: 0, credit: betrag, taxCode: null },
        ],
      }),
    );
  }
  const rahmen = (kr: "SKR03" | "SKR04") => sql`update company set kontenrahmen = ${kr}::kontenrahmen`;
  const entwurf = (kind: "wechsel" | "direkt" = "wechsel") => wechsel.bilanzEntwurf({ year: 2026, kind }, HEUTE);

  it.each([
    ["SKR03", "SKR04"],
    ["SKR04", "SKR03"],
  ] as const)("%s → %s: nennt jeden Bestand mit Konto, Name und Betrag, rechnet aber keinen um", async (alt, neu) => {
    const k = ACCOUNTS[alt];
    await rahmen(alt);
    await buchen("2025-12-30", k.geldtransit, k.bank, 100_000);
    await buchen("2025-12-30", k.vorsteuer[1900], k.verbindlichkeiten, 1_900);
    // Privat- und Erfolgskonten sind keine Bestände, ein ausgeglichenes Konto auch nicht
    await buchen("2025-12-30", k.privatentnahmen, alt === "SKR03" ? "8400" : "4400", 5_000);
    await buchen("2025-12-30", k.forderungen, k.privateinlagen, 700);
    await buchen("2025-12-31", k.privatentnahmen, k.forderungen, 700);
    expect((await entwurf()).frueher).toBeNull();

    await rahmen(neu);
    const e = await entwurf();
    expect(e.balances).toEqual([]);
    expect(e.corrections).toEqual([]);
    const bestand = (account: string, saldo: number) => ({ account, saldo, name: ledger.accountName(alt, account) });
    expect(e.frueher?.kontenrahmen).toBe(alt);
    expect(e.frueher?.balances).toEqual(
      [bestand(k.geldtransit, 100_000), bestand(k.bank, -100_000), bestand(k.vorsteuer[1900], 1_900), bestand(k.verbindlichkeiten, -1_900)].sort((x, y) =>
        x.account < y.account ? -1 : 1,
      ),
    );
    expect(e.frueher?.balances.every((r) => r.name !== "")).toBe(true);
    // Die alten Buchungen gibt es nur beim Wechsel; beim direkten Einstieg bleibt es bei der Sperre
    expect((await entwurf("direkt")).frueher).toBeNull();
  });

  it("nennt ein Bankkonto nicht, dessen Kontostand schon im Entwurf steht", async () => {
    await buchen("2025-12-30", ACCOUNTS.SKR03.geldtransit, ACCOUNTS.SKR03.bank, 100_000);
    await rahmen("SKR04");
    const [bank] = await sql`insert into bank_accounts (name, iban) values ('Hausbank', 'DE02120300000000202051') returning id`;
    expect((await entwurf()).frueher?.balances.map((r) => r.account)).toEqual(["1200", "1360"]);

    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped, period_from, period_to, opening_balance)
      values (${bank!.id}, 'Muster.xml', 'muster', 'camt053', 0, 0, '2025-12-01', '2025-12-31', 50000)`;
    const e = await entwurf();
    expect(e.balances).toEqual([{ account: ACCOUNTS.SKR04.bank, saldo: 50_000, name: "Bank" }]);
    expect(e.frueher).toEqual({ kontenrahmen: "SKR03", balances: [{ account: "1360", saldo: 100_000, name: "Geldtransit" }] });
  });

  it.each([
    ["Kontostand 0 ist bekannt", [0], null, false],
    ["zwei Banken auf einem Sachkonto", [1_234, 100], 1_334, false],
    ["ein Kontostand fehlt", [null, 1_234], 500, true],
  ] as const)("Geldkonto, %s: Vorschlag und Liste", async (_, staende, vorschlag, genannt) => {
    await buchen("2024-12-30", ACCOUNTS.SKR03.bank, ACCOUNTS.SKR03.privateinlagen, 700);
    await rahmen("SKR04");
    await buchen("2025-12-30", ACCOUNTS.SKR04.bank, ACCOUNTS.SKR04.privateinlagen, 500);
    for (const [i, stand] of staende.entries()) {
      const [bank] = await sql`insert into bank_accounts (name, iban) values (${`Bank ${i}`}, ${`DE0212030000000020205${i}`}) returning id`;
      if (stand !== null)
        await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped, period_from, period_to, opening_balance)
          values (${bank!.id}, 'Muster.xml', ${`muster${i}`}, 'camt053', 0, 0, '2025-12-01', '2025-12-31', ${stand})`;
    }
    const e = await entwurf();
    expect(e.balances.find((r) => r.account === ACCOUNTS.SKR04.bank)?.saldo ?? null).toBe(vorschlag);
    expect(e.frueher?.balances.map((r) => [r.account, r.saldo]) ?? []).toEqual(genannt ? [[ACCOUNTS.SKR03.bank, 700]] : []);
    expect(e.hinweise.some((h) => h.startsWith("Bank 0: "))).toBe(genannt);
  });

  it.each([
    ["SKR03", "SKR04", ["0880", "1892", "9000"]],
    ["SKR04", "SKR03", ["2010", "2180", "9000"]],
  ] as const)("%s → %s: Kapital, Privates, Vortrag und das Bilanzjahr selbst stehen in keiner Liste", async (alt, neu, ohne) => {
    await rahmen(alt);
    for (const konto of ohne) await buchen("2025-12-30", ACCOUNTS[alt].geldtransit, konto, 100);
    const summe = ohne.length * 100;
    expect((await entwurf()).balances.map((r) => [r.account, r.saldo])).toEqual([[ACCOUNTS[alt].geldtransit, summe]]);

    await rahmen(neu);
    await buchen("2026-01-05", ACCOUNTS[neu].geldtransit, ACCOUNTS[neu].privateinlagen, 5_000);
    const e = await entwurf();
    expect(e.balances).toEqual([]);
    expect(e.frueher?.balances.map((r) => [r.account, r.saldo])).toEqual([[ACCOUNTS[alt].geldtransit, summe]]);
  });

  it("private und ausgeschlossene Bankkonten ändern weder Vorschlag noch Liste", async () => {
    await buchen("2025-12-30", ACCOUNTS.SKR03.bank, ACCOUNTS.SKR03.privateinlagen, 700);
    await rahmen("SKR04");
    const konten = await sql`insert into bank_accounts (name, iban, purpose) values
      ('Privat', 'DE02120300000000202051', 'privat'), ('Ausgeschlossen', 'DE02120300000000202052', 'geschaeft') returning id`;
    for (const { id } of konten)
      await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped, period_from, period_to, opening_balance)
        values (${id}, 'Muster.xml', ${id}, 'camt053', 0, 0, '2025-12-01', '2025-12-31', 999)`;
    await sql`update bank_accounts set excluded_at = now() where name = 'Ausgeschlossen'`;
    const e = await entwurf();
    expect(e.balances).toEqual([]);
    expect(e.frueher?.balances.map((r) => [r.account, r.saldo])).toEqual([[ACCOUNTS.SKR03.bank, 700]]);
  });

  it("Bestände beider Kontenrahmen: der heutige im Entwurf, der frühere daneben", async () => {
    await sql`update company set kontenrahmen = 'SKR04'`;
    await buchen("2024-12-30", ACCOUNTS.SKR04.geldtransit, ACCOUNTS.SKR04.privateinlagen, 30_000);
    await rahmen("SKR03");
    await buchen("2025-12-30", ACCOUNTS.SKR03.geldtransit, ACCOUNTS.SKR03.privateinlagen, 20_000);
    const e = await entwurf();
    expect(e.balances).toEqual([{ account: "1360", saldo: 20_000, name: "Geldtransit" }]);
    expect(e.frueher).toEqual({ kontenrahmen: "SKR04", balances: [{ account: "1460", saldo: 30_000, name: "Geldtransit" }] });
  });
});
