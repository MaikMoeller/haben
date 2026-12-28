import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const TARGET = "0433_freie_rechnungsintervalle";
/** Spalten der Referenzen BT-11 bis BT-19 (#688) */
const REFERENZEN = [
  "project_reference",
  "contract_reference",
  "buyer_order_reference",
  "seller_order_reference",
  "receiving_advice_reference",
  "despatch_advice_reference",
  "tender_reference",
  "invoiced_object_identifier",
  "invoiced_object_scheme",
  "buyer_accounting_reference",
];

function migrationsBefore(dir: string) {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
  const index = journal.entries.findIndex(({ tag }) => tag === TARGET);
  if (index < 0) throw new Error(`Migration ${TARGET} fehlt.`);
  const entries = journal.entries.slice(0, index);
  mkdirSync(join(dir, "meta"));
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) symlinkSync(join(MIGRATIONS, `${tag}.sql`), join(dir, `${tag}.sql`));
}

describe.skipIf(!testDatabaseUrl)("Upgrade für freie Rechnungsintervalle (Postgres, #2515)", () => {
  it("erhält Altbestand, Audit und den separaten Constraint für Dauerbelege", async () => {
    const name = new URL(testDatabaseUrl!).pathname.slice(1);
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await admin`drop database if exists ${admin(name)} with (force)`;
      await admin`create database ${admin(name)}`;
    } finally {
      await admin.end();
    }
    const before = mkdtempSync(join(tmpdir(), "haben-migration-rechnungsintervalle-"));
    const sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    try {
      migrationsBefore(before);
      const database = drizzle(sql);
      await migrate(database, { migrationsFolder: before });
      const presets = ["P1W", "P2W", "P4W", "P1M", "P2M", "P3M", "P6M", "P1Y"];
      await sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', 'upgrade:altbestand', true)`;
        const [customer] = await tx`insert into contacts(name) values ('Musterkunde') returning id`;
        for (const recurrence of presets) {
          await tx`insert into recurring_invoices (name, contact_id, recurrence, lines, anchor_day, next_date)
            values (${recurrence}, ${customer!.id}, ${recurrence}, '[]'::jsonb, 31, '2027-01-31')`;
        }
      });
      // Spätere Migrationen ergänzen Spalten ohne Wert für den Altbestand (Markenprofil #245, Ansprechpartner #3465, Laufzeit #4050, Referenzen #688)
      const spaeter = ["letterhead_profile_id", "contact_person_id", "min_term_end", "renewal_months", "notice_period", "notice_done_for", ...REFERENZEN];
      const invoices = () => sql`select to_jsonb(r) - ${spaeter}::text[] as row from recurring_invoices r order by id`;
      const audit = () => sql`select count(*)::int from audit_log where table_name = 'recurring_invoices'`;
      const documentsConstraint = () => sql`select pg_get_constraintdef(oid) from pg_constraint where conname = 'recurring_documents_recurrence'`;
      const originalRows = await invoices();
      const originalAudit = await audit();
      const originalDocumentsConstraint = await documentsConstraint();
      await migrate(database, { migrationsFolder: MIGRATIONS });
      expect(await invoices()).toEqual(originalRows);
      expect(await audit()).toEqual(originalAudit);
      expect(await documentsConstraint()).toEqual(originalDocumentsConstraint);

      const change = (recurrence: string) =>
        sql.begin(async (tx) => {
          await tx`select set_config('haben.actor', 'upgrade:test', true)`;
          await tx`update recurring_invoices set recurrence = ${recurrence} where name = 'P1M'`;
        });
      for (const value of ["P4M", "P3Y", "P119987M", "P9998Y"]) await change(value);
      for (const value of ["P0M", "P-1Y", "P1.5M", "P3W", "P1Y1M", "P4M\n", "P119988M", "P9999Y"]) {
        await expect(change(value)).rejects.toThrow(/recurring_recurrence/);
      }
    } finally {
      await sql.end();
      rmSync(before, { recursive: true, force: true });
    }
  }, 120_000);
});
