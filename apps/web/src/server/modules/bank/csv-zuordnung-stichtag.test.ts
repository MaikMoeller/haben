import type { BankCsvMapping } from "@haben/import";
import { sql as rawSql } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Stichtagsausnahme mit CSV-Spaltenzuordnung (Postgres)", () => {
  let bank: typeof import("./index.ts");
  let zuordnung: typeof import("./csv-zuordnung.ts");
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    zuordnung = await import("./csv-zuordnung.ts");
    db = await import("../../db/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate allocations, bank_transactions, bank_imports, import_sources, bank_accounts cascade`;
  });

  const kontoMitStichtag = async () => {
    const konto = await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" });
    await bank.addExternalSource(actor, { accountId: konto.id, provider: "test-provider", externalAccountId: "bank", cutoverDate: "2026-10-01" });
    return konto;
  };

  it("lehnt eine bekannte Bankdatei ab, wenn eine Zuordnungsbestätigung mitgegeben wird", async () => {
    const konto = await kontoMitStichtag();
    const auszug = { filename: "luecke.csv", bytes: new TextEncoder().encode("TagX;TextX;BetragX\n2026-10-02;Telekom;-10,00\n") };
    const mapping: BankCsvMapping = { header: ["TagX", "TextX", "BetragX"], columns: { bookingDate: 0, purpose: 1, amount: 2 }, amountFormat: "de" };
    const vorher = await zuordnung.importCsvZuordnung(actor, auszug, { accountId: konto.id, headerRow: 0, mapping });
    const bekannt = {
      filename: "cb.csv",
      bytes: new TextEncoder().encode(
        "Buchungstag;Wertstellung;Umsatzart;Buchungstext;Betrag;Währung;IBAN Kontoinhaber;Kategorie;Sender;Empfänger;Verwendungszweck\n02.10.2026;02.10.2026;Lastschrift;x;-10,00;EUR;DE89370400440532013000;;;;Test\n",
      ),
    };
    await expect(zuordnung.importStatementFile(actor, bekannt, konto.id, "trotzdem", vorher.abrufAusgelassen?.zuordnungBestaetigung)).rejects.toThrow(
      "Spaltenzuordnung hat sich geändert",
    );
    expect(await sql`select id from bank_transactions where bank_account_id = ${konto.id}`).toEqual([]);
  });

  it("rollt die Stichtagsausnahme zurück, wenn sich die Spaltenzuordnung während des Wartens auf die Kontosperre ändert", async () => {
    const konto = await kontoMitStichtag();
    const auszug = { filename: "luecke.csv", bytes: new TextEncoder().encode("TagX;TextX;BetragA;BetragB\n2026-10-02;Telekom;-10,00;-99,00\n") };
    const mapping = (amount: number): BankCsvMapping => ({
      header: ["TagX", "TextX", "BetragA", "BetragB"],
      columns: { bookingDate: 0, purpose: 1, amount },
      amountFormat: "de",
    });
    const vorher = await zuordnung.importCsvZuordnung(actor, auszug, { accountId: konto.id, headerRow: 0, mapping: mapping(2) });
    const freigabe = vorher.abrufAusgelassen?.zuordnungBestaetigung;
    const neu = mapping(3);

    let gesperrt!: () => void;
    const sperreAktiv = new Promise<void>((resolve) => {
      gesperrt = resolve;
    });
    let freigeben!: () => void;
    const sperreLoesen = new Promise<void>((resolve) => {
      freigeben = resolve;
    });
    const sperre = sql.begin(async (tx) => {
      await tx`select 1 from bank_accounts where id = ${konto.id} for update`;
      gesperrt();
      await sperreLoesen;
      await tx`update bank_accounts set csv_mapping = ${JSON.stringify(neu)}::jsonb where id = ${konto.id}`;
    });
    try {
      await sperreAktiv;
      // Die Erwartung hängt vor dem Freigeben an der Ablehnung: Sie kann schon kommen, bevor der Test weiterläuft
      const abgelehnt = expect(zuordnung.importStatementFile(actor, auszug, konto.id, "trotzdem", freigabe)).rejects.toThrow(
        "Spaltenzuordnung hat sich geändert",
      );
      await expect
        .poll(
          async () =>
            (
              await db.db.execute(
                rawSql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%bank_accounts%'`,
              )
            ).length,
          { timeout: 5000 },
        )
        .toBeGreaterThan(0);
      freigeben();
      await sperre;

      await abgelehnt;
      expect(await sql`select id from bank_transactions where bank_account_id = ${konto.id}`).toEqual([]);
      expect((await sql`select csv_mapping from bank_accounts where id = ${konto.id}`)[0]!.csv_mapping).toEqual(neu);
    } finally {
      freigeben();
      await sperre.catch(() => undefined);
    }
  }, 20_000);
});
