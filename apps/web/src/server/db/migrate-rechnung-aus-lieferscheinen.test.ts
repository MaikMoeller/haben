import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { problems, rolledBack, tamper } from "../modules/auswertungen/test-anhaengbar.ts";
import { testDatabaseUrl } from "../test-db.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
const TAG = "_rechnung_aus_lieferscheinen";

/*
 * Migration „Rechnung aus Lieferscheinen“ (#3546): neue Spalte an invoice_lines, einem Teil des Siegels der Rechnung.
 * Festgeschriebene Rechnungen bleiben, wie sie sind: Die Spalte ist leer, ihr Siegel und die Hash-Kette gelten weiter.
 */
describe.skipIf(!testDatabaseUrl)("Migration: Lieferschein an Rechnungspositionen (Postgres)", () => {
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
      cpSync(MIGRATIONS, previous, { recursive: true });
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

  async function rechnung(number: string) {
    return sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test:vorher', true)`;
      const [row] = await tx`insert into invoices (issue_date, due_date, net, tax, gross, external_source, external_id)
        values ('2026-10-02', '2026-10-16', 10000, 1900, 11900, 'fremdsystem', ${number}) returning id`;
      await tx`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
        values (${row!.id}, 1, 'Steuergerät', 1000, 'Stk.', 10000, 1900, 10000)`;
      await tx`update invoices set status = 'final', number = ${number}, locked_at = now() where id = ${row!.id}`;
      return row!.id as string;
    });
  }

  it("lässt Zeilen, Siegel und Kette des Bestands unverändert und versiegelt den Lieferschein neuer Positionen", async () => {
    const alt = await rechnung("RE-2026-11");
    // Arbeitsanteil: leere Spalten aus 0617 (#3620), eigenes Erlöskonto aus 0674 (#1281), Kaution aus 0675 (#1664)
    const zeile = () =>
      sql`select to_jsonb(l) - 'kaution' - 'delivery_note_id' - 'arbeitsanteil_prozent' - 'arbeitsanteil_betrag' - 'own_account_id' as inhalt from invoice_lines l where invoice_id = ${alt}`;
    const siegel = () => sql`select * from seals where table_name = 'invoices' and row_id = ${alt} order by id`;
    const kette = (bis: string) => sql`select seq, prev_hash, row_hash from audit_log where seq <= ${bis} order by seq`;
    const [kopf] = await sql`select seq from audit_chain`;
    const vorher = { zeile: await zeile(), siegel: await siegel(), kette: await kette(kopf!.seq) };
    expect(vorher.siegel).toHaveLength(1);

    await migrieren(MIGRATIONS);

    expect({ zeile: await zeile(), siegel: await siegel(), kette: await kette(kopf!.seq) }).toEqual(vorher);
    expect(await sql`select delivery_note_id from invoice_lines where invoice_id = ${alt}`).toEqual([{ delivery_note_id: null }]);
    const neu = await rechnung("RE-2026-12");
    expect(await problems(sql)).toEqual([]);
    // Am Schreibschutz vorbei geändert: an der alten wie an der neuen fällt es auf
    for (const id of [alt, neu]) {
      const befunde = await rolledBack(sql, async (tx) => {
        const [note] = await tx`insert into delivery_notes (number, number_year, number_counter, issue_date, document, pdf_sha256)
          values ('LS-2026-001', 2026, 1, '2026-10-01', '{}', repeat('a', 64)) returning id`;
        await tamper(tx, () => tx`update invoice_lines set delivery_note_id = ${note!.id} where invoice_id = ${id}`);
        return problems(tx);
      });
      expect(befunde).toContainEqual(expect.objectContaining({ tabelle: "invoices", zeile: id }));
    }
  }, 120_000);
});
