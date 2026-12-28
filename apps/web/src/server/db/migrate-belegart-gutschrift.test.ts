import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { problems, rolledBack, tamper } from "../modules/auswertungen/test-anhaengbar.ts";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const TAG = "_belegart_gutschrift";

/*
 * Migration „Belegart Gutschrift“ (#3744): neue Spalte an der versiegelten Tabelle invoices. Schon übernommene Gutschriften
 * bleiben, wie sie sind: Die Spalte ist leer, ihr Siegel und die Hash-Kette bleiben unverändert und gültig.
 */
describe.skipIf(!testDatabaseUrl)("Migration: Belegart an festgeschriebenen Rechnungen (Postgres)", () => {
  let sql: postgres.Sql;

  async function migrieren(migrationsFolder: string) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder });
  }

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const previous = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    try {
      kopiereMigrationen(MIGRATIONS, previous);
      const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
      const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith(TAG));
      expect(idx).toBeGreaterThan(0);
      writeFileSync(join(previous, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
      sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
      await migrieren(previous);
    } finally {
      rmSync(previous, { recursive: true, force: true });
    }
  }, 120_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Eine übernommene, festgeschriebene Rechnung; vor der Migration steht die Gutschrift nur in der Notiz */
  async function uebernommen(number: string, note: string) {
    return sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      const [row] = await tx`insert into invoices (issue_date, due_date, net, tax, gross, note, external_source, external_id)
        values ('2026-10-02', '2026-10-16', 10000, 1900, 11900, ${note}, 'fremdsystem', ${number}) returning id`;
      await tx`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
        values (${row!.id}, 1, 'Provision', 1000, 'Psch.', 10000, 1900, 10000)`;
      await tx`update invoices set status = 'final', number = ${number}, locked_at = now() where id = ${row!.id}`;
      return row!.id as string;
    });
  }

  it("lässt Zeilen, Siegel und Kette des Bestands unverändert und versiegelt neue Belege mit der Belegart", async () => {
    const alt = await uebernommen("GS-2026-11", "Gutschrift aus dem Fremdsystem übernommen; das PDF ist das Original.");
    const zeile = () =>
      sql`select to_jsonb(i)-'document_type'-'project_reference'-'contract_reference'-'receiving_advice_reference'-'tender_reference'-'invoiced_object_identifier'-'invoiced_object_scheme'-'buyer_accounting_reference' as inhalt from invoices i where id = ${alt}`;
    const siegel = () => sql`select * from seals where table_name = 'invoices' and row_id = ${alt} order by id`;
    const kette = (bis: string) => sql`select seq, prev_hash, row_hash from audit_log where seq <= ${bis} order by seq`;
    const [kopf] = await sql`select seq from audit_chain`;
    const vorher = { zeile: await zeile(), siegel: await siegel(), kette: await kette(kopf!.seq) };
    expect(vorher.siegel).toHaveLength(1);
    expect(await problems(sql)).toEqual([]);

    await migrieren(MIGRATIONS);

    expect({ zeile: await zeile(), siegel: await siegel(), kette: await kette(kopf!.seq) }).toEqual(vorher);
    expect(await sql`select document_type from invoices where id = ${alt}`).toEqual([{ document_type: null }]);
    expect(await problems(sql)).toEqual([]);

    const neu = await uebernommen("SHOP-1042", "");
    expect(await problems(sql)).toEqual([]);
    // Am Schreibschutz vorbei geändert: an der alten wie an der neuen fällt es auf
    for (const id of [alt, neu]) {
      const befunde = await rolledBack(sql, async (tx) => {
        await tamper(tx, () => tx`update invoices set document_type = 'gutschrift' where id = ${id}`);
        return problems(tx);
      });
      expect(befunde).toContainEqual(expect.objectContaining({ tabelle: "invoices", zeile: id }));
    }
  }, 120_000);
});
