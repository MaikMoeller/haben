import { randomUUID } from "node:crypto";
import type { Cents } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Review #3751: die Sperren aus 0559 selbst, an der App vorbei. Die Tests in kontoauszug.test.ts gehen durch das Modul,
 * das dieselben Regeln vorher prüft und je Konto serialisiert; die Trigger erreichen sie nicht.
 */
const actor = "test-review";
const cent = (wert: number): Cents => wert;
const pdf = (text: string) => ({ bytes: new TextEncoder().encode(`%PDF-1.7\n${text}\n%%EOF`), filename: `${text}.pdf` });

describe.skipIf(!testDatabaseUrl)("Review #3751: Trigger der Kontoauszüge", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  let konto: string;
  let umsatz: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_statement_cancellations, bank_statement_transactions, bank_statements, seals, bank_manual_entries,
      bank_neutralizations, allocations, import_sources, bank_transactions, bank_imports, psp_connections, bank_accounts,
      journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" })).id;
    umsatz = await neuerUmsatz(konto);
  });

  async function neuerUmsatz(bankAccountId: string) {
    const r = await bank.umsatzEintragen(actor, {
      id: randomUUID(),
      bankAccountId,
      bookingDate: "2026-03-02",
      amount: cent(4711),
      counterpartyName: "Testkunde",
    });
    return r.transactionId;
  }

  const entwurf = async (name: string) =>
    (
      await bank.auszugAnlegen(
        actor,
        {
          bankAccountId: konto,
          periodFrom: "2026-03-01",
          periodTo: "2026-03-31",
          openingBalance: null,
          closingBalance: null,
          transactionIds: [],
        },
        pdf(name),
      )
    ).id;

  const verknuepfen = (tx: postgres.Sql, auszug: string, transaktion: string) =>
    tx`insert into bank_statement_transactions (statement_id, transaction_id) values (${auszug}, ${transaktion})`;

  it("lässt einen Umsatz auch per SQL nur auf einen Auszug, auch bei zwei gleichzeitigen Transaktionen", async () => {
    const [a, b] = [await entwurf("a"), await entwurf("b")];
    const ergebnisse = await Promise.allSettled(
      [a, b].map((id) =>
        sql.begin(async (tx) => {
          await tx`select set_config('haben.actor', ${actor}, true)`;
          await verknuepfen(tx as unknown as postgres.Sql, id, umsatz);
          await tx`select pg_sleep(0.3)`;
        }),
      ),
    );
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((ergebnisse.find((e) => e.status === "rejected") as PromiseRejectedResult).reason)).toContain("anderen Kontoauszug");
  });

  it("verknüpft keinen Umsatz eines anderen Kontos", async () => {
    const id = await entwurf("fremd");
    const anderes = (await bank.createAccount(actor, { name: "Tagesgeld", iban: "DE02 1203 0000 0000 2020 51" })).id;
    await expect(verknuepfen(sql, id, await neuerUmsatz(anderes))).rejects.toThrow("gehört nicht zum Konto");
  });

  it("hängt dieselbe Datei nicht an zwei Auszüge, legt keinen festgeschrieben an und storniert keinen Entwurf", async () => {
    const id = await entwurf("datei");
    const kopie = (locked: boolean) => sql`insert into bank_statements (bank_account_id, filename, sha256, mime_type, period_from, period_to,
        created_by, locked_at)
      select bank_account_id, filename, ${locked ? "a".repeat(64) : sql`sha256`}, mime_type, period_from, period_to, created_by,
        ${locked ? sql`now()` : null} from bank_statements where id = ${id}`;
    await expect(kopie(false)).rejects.toThrow("hängt schon");
    await expect(kopie(true)).rejects.toThrow("entsteht als Entwurf");
    await expect(sql`insert into bank_statement_cancellations (statement_id, created_by) values (${id}, ${actor})`).rejects.toThrow("nicht festgeschrieben");
    await expect(sql`update bank_statements set sha256 = ${"b".repeat(64)} where id = ${id}`).rejects.toThrow("stehen fest");
  });
});
