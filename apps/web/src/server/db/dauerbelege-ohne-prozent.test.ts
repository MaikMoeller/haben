import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const TAG = "0458_dauerbelege_ohne_prozent";
const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const migration = readFileSync(join(MIGRATIONS, `${TAG}.sql`), "utf8").split("--> statement-breakpoint");

describe.skipIf(!testDatabaseUrl)("Dauerbelege: Update nach der Umstellung auf Positionen (#2311, Postgres)", () => {
  let sql: postgres.Sql;
  beforeAll(async () => {
    sql = await setupTestDb();
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  it("bricht mit dem Updateweg ab und erhält alle Werte, bis auch die letzte Vorlage umgestellt ist", async () => {
    await sql.begin(async (tx) => {
      await tx`create temporary table recurring_documents (
        private_share smallint not null constraint recurring_documents_private_share check (private_share between 0 and 100),
        amounts jsonb not null
      ) on commit drop`;
      await tx`insert into recurring_documents values (0, '[]'), (25, '[]')`;
      const migrieren = () =>
        tx.savepoint(async (sp) => {
          for (const statement of migration) await sp.unsafe(statement);
        });
      await expect(migrieren()).rejects.toThrow(/0\.17\.0/);
      expect(await tx`select private_share from recurring_documents order by private_share`).toEqual([{ private_share: 0 }, { private_share: 25 }]);
      const zeilen = [
        { category: "telefon", net: 3000 },
        { category: "privatentnahme", net: 1000 },
      ];
      await tx`update recurring_documents set private_share = 0, amounts = ${JSON.stringify(zeilen)}::jsonb where private_share = 25`;
      await migrieren();
      expect(await tx`select * from recurring_documents order by jsonb_array_length(amounts)`).toEqual([{ amounts: [] }, { amounts: zeilen }]);
      expect(
        await tx`select conname from pg_constraint where conrelid = 'pg_temp.recurring_documents'::regclass and conname = 'recurring_documents_private_share'`,
      ).toEqual([]);
    });
  });
});

/*
 * Dieselbe Migration auf der echten Tabelle und mit dem Migrator wie beim Start (migrate.ts): Er wendet alle offenen
 * Migrationen in einer Transaktion an. Bricht sie ab, bleibt die Datenbank auf dem Stand davor, samt Spalte, Werten und
 * Liste der angewendeten Migrationen, und ein Start mit 0.17.0 oder 0.18.0 findet die Vorlage noch.
 */
describe.skipIf(!testDatabaseUrl)("Migration 0458 auf einem Bestand mit Dauerbelegen (#2311, Postgres)", () => {
  let sql: postgres.Sql;
  let vorher: string;
  /** Bis einschließlich 0458: Spätere Migrationen (etwa 0486, Kategorie in die Positionen) schreiben eigene Audit-Einträge */
  let bis: string;

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    vorher = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, vorher);
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = journal.entries.findIndex((e: { tag: string }) => e.tag === TAG);
    expect(idx).toBeGreaterThan(0);
    writeFileSync(join(vorher, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, idx) }));
    bis = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, bis);
    writeFileSync(join(bis, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, idx + 1) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    await migrate(drizzle(sql), { migrationsFolder: vorher });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Vorlage aus der Zeit vor den Positionen: Telefon 40,00 € + 7,60 € mit `privateShare` % Privatanteil an der Vorlage */
  async function vorlage(name: string, privateShare: number) {
    const [row] = await sql<{ id: string }[]>`insert into recurring_documents
        (name, supplier_name, category, payment, private_share, amounts, tax_shown, kleinbetrag, recurrence, anchor_day, start_date, next_date,
         due_days, sha256, filename, mime_type, size)
      values (${name}, 'Telekom Deutschland', 'telefon', 'bank', ${privateShare},
              ${JSON.stringify([{ taxRate: 1900, net: 4_000, tax: 760 }])}::jsonb, true, false, 'P1M', 1, '2026-09-01', '2026-09-01',
              0, ${"a".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)
      returning id`;
    return row!.id;
  }

  const spalte = () => sql`select column_name from information_schema.columns where table_name = 'recurring_documents' and column_name = 'private_share'`;

  it("bricht mit Prozentwert ab und lässt alles stehen; nach der Umstellung entfernt es Spalte und Check", async () => {
    const ohne = await vorlage("Ohne Anteil", 0);
    const alt = await vorlage("Mit 25 %", 25);
    const angewendet = await sql`select hash from drizzle.__drizzle_migrations order by id`;
    const audit = await sql`select count(*)::int as n from audit_log where table_name = 'recurring_documents'`;

    await expect(migrate(drizzle(sql), { migrationsFolder: bis })).rejects.toThrow(/0\.17\.0 oder 0\.18\.0/);
    expect(await sql`select hash from drizzle.__drizzle_migrations order by id`).toEqual(angewendet);
    expect(await spalte()).toEqual([{ column_name: "private_share" }]);
    expect(await sql`select id, private_share, amounts from recurring_documents order by private_share`).toEqual([
      { id: ohne, private_share: 0, amounts: [{ taxRate: 1900, net: 4_000, tax: 760 }] },
      { id: alt, private_share: 25, amounts: [{ taxRate: 1900, net: 4_000, tax: 760 }] },
    ]);

    // So hinterlässt der Start mit 0.17.0 die Vorlage (dauerbelege-positionen.ts dort): Entnahmezeile, Prozentwert 0
    const zeilen = [
      { key: "k1", category: "telefon", taxRate: 1900, net: 3_000, tax: 570, description: "" },
      { key: "k2", parentKey: "k1", category: "privatentnahme", taxRate: 1900, net: 1_000, tax: 190, description: "" },
    ];
    await sql`update recurring_documents set private_share = 0, amounts = ${JSON.stringify(zeilen)}::jsonb where id = ${alt}`;
    await migrate(drizzle(sql), { migrationsFolder: bis });
    expect(await spalte()).toEqual([]);
    expect(await sql`select conname from pg_constraint where conname = 'recurring_documents_private_share'`).toEqual([]);
    expect(await sql`select amounts from recurring_documents where id = ${alt}`).toEqual([{ amounts: zeilen }]);
    // Das Entfernen der Spalte schreibt nichts ins Audit-Log; die Einträge davor bleiben
    expect(await sql`select count(*)::int as n from audit_log where table_name = 'recurring_documents'`).toEqual([{ n: audit[0]!.n + 1 }]);
  }, 180_000);
});
