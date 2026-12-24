import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Kontonamen im Journal (Postgres)", () => {
  let journal: typeof import("./journal.ts");
  let namen: typeof import("./geldkonto-namen.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    journal = await import("./journal.ts");
    namen = await import("./geldkonto-namen.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  // Die Kategorie heißt „Privatentnahme“, das Konto weiter „Privatentnahmen“ (#1975)
  it.each([
    ["SKR03", "1800"],
    ["SKR04", "2100"],
  ] as const)("%s %s heißt Privatentnahmen", (kontenrahmen, konto) => {
    expect(journal.accountName(kontenrahmen, konto)).toBe("Privatentnahmen");
  });

  // Eigene Sachkonten der Bankkonten heißen wie die Bank (#1853); dahinter beginnen die Finanzmittelanlagen
  it.each([
    ["SKR03", "1201", "Bank"],
    ["SKR04", "1888", "Bank"],
    ["SKR03", "1290", ""],
  ] as const)("%s %s heißt „%s“", (kontenrahmen, konto, name) => {
    expect(journal.accountName(kontenrahmen, konto)).toBe(name);
  });

  // Aufgehobene Buchungen bleiben im Journal, ihr Konto behält dort also seinen Namen (#580)
  it("nennt ein ausgeschlossenes Konto weiter, sobald ein Umsatz einmal zugeordnet war", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000058${n}`;
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`insert into company (id, name, strasse, plz, ort, email, telefon, bundesland, iban, kontenrahmen)
        values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '+49 421 1', 'HB', 'DE12120300001234567890', 'SKR03')`;
      await tx`insert into bank_accounts (id, name, iban, bank_ledger_index, excluded_at) values
        (${id(1)}, 'Rücklage', 'DE12120300001234567890', 1, null),
        (${id(2)}, 'Fehlimport', 'DE89370400440532013000', 2, now()),
        (${id(3)}, 'Fremd', 'DE02120300000000202051', 3, now())`;
      await tx`insert into bank_transactions (id, bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${id(4)}, ${id(2)}, ${id(4)}, '2026-06-15', -500, 'Sparkasse', 'Gebühr', 'h580')`;
      await tx`insert into allocations (id, transaction_id, kind, amount) values (${id(5)}, ${id(4)}, 'gebuehren', -500)`;
      await tx`insert into allocations (id, transaction_id, kind, amount, reverses_id) values (${id(6)}, ${id(4)}, 'gebuehren', 500, ${id(5)})`;
    });
    const erwartet = [
      ["1201", "Rücklage"],
      ["1202", "Fehlimport"],
    ];
    expect([...(await namen.loadGeldkontoNamen()).SKR03].sort()).toEqual(erwartet);
    // Die Schnellsuche liest sie in einer eigenen Abfrage
    expect([...(await namen.kontenrahmenMitGeldkontoNamen()).namen].sort()).toEqual(erwartet);
  });
});
