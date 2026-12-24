import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* „So wird gebucht“ nennt an Geldkonten den Namen aus „Bank“ wie das Journal (#3761, #3743) */
describe.skipIf(!testDatabaseUrl)("Zeilen der Buchungsvorschau (Postgres)", () => {
  let sql: postgres.Sql;
  let buchhaltung: typeof import("./index.ts");
  let db: typeof import("../../db/index.ts").db;
  let loadCompany: typeof import("../stammdaten/index.ts").loadCompany;

  beforeAll(async () => {
    sql = await setupTestDb();
    buchhaltung = await import("./index.ts");
    ({ db } = await import("../../db/index.ts"));
    ({ loadCompany } = await import("../stammdaten/index.ts"));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_accounts, company cascade`;
  });

  it.each([
    ["SKR03", "1200"],
    ["SKR04", "1800"],
  ] as const)("%s: Kreditkarte mit Namen, die Bank %s ohne", async (kontenrahmen, bank) => {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${kontenrahmen})`;
    await sql`insert into bank_accounts (name, purpose, ledger_index) values ('Firmenkarte', 'kreditkarte', 2)`;
    const { geldkonto } = await import("@haben/core");
    const konto = geldkonto(kontenrahmen, { ledgerIndex: 2, bankLedgerIndex: null, cardClearingAccount: false });
    const zeilen = await buchhaltung.vorschauZeilen(db, await loadCompany(), "2026-10-02", "document", [
      { account: bank, debit: 500, credit: 0, taxCode: null },
      { account: konto, debit: 0, credit: 500, taxCode: null },
    ]);
    expect(zeilen.map((z) => z.name)).toEqual([expect.not.stringContaining("("), expect.stringContaining("(Firmenkarte)")]);
  });
});
