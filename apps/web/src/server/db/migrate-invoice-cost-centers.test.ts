import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const migrations = fileURLToPath(new URL("../../../drizzle", import.meta.url));

describe.skipIf(!testDatabaseUrl)("Rechnungspositions-Kostenstellen und Belegsiegel (#2521, Postgres)", () => {
  it("erhält ältere Belegsiegel und schützt die Kostenstellen neuer Rechnungen", async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await admin`drop database if exists ${admin(name)} with (force)`;
      await admin`create database ${admin(name)}`;
    } finally {
      await admin.end();
    }
    const journal = JSON.parse(readFileSync(join(migrations, "meta/_journal.json"), "utf8"));
    const vorher = mkdtempSync(join(tmpdir(), "haben-migration-rechnungsposition-"));
    const sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    try {
      kopiereMigrationen(migrations, vorher);
      const seitKostenstellen = journal.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith("_rechnungsposition_kostenstelle"));
      expect(seitKostenstellen).toBeGreaterThan(0);
      const bis = (ende: number) => writeFileSync(join(vorher, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, ende) }));
      bis(seitKostenstellen);
      await migrate(drizzle(sql), { migrationsFolder: vorher });
      async function entwurf() {
        const [beleg] = await sql<{ id: string }[]>`insert into invoices (issue_date, due_date, net, tax, gross, pdf)
          values ('2026-12-01', '2026-12-15', 30000, 0, 30000, ${Buffer.from("%PDF Testkostenstelle")}) returning id`;
        const id = beleg!.id;
        await sql`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
          values (${id}, 1, 'Leistung', 1000, 'Psch.', 30000, 0, 30000)`;
        await sql`insert into invoice_taxes (invoice_id, rate, base, tax) values (${id}, 0, 30000, 0)`;
        await sql`insert into invoice_attachments (invoice_id, filename, mime_type, sha256, size)
          values (${id}, 'anhang.pdf', 'application/pdf', ${"f".repeat(64)}, 10)`;
        return id;
      }
      async function siegel(id: string) {
        const [row] = await sql<{ format: number; digest: string; body: string }[]>`select s.format, s.digest, d.body
          from seals s join seal_documents d on d.seal_id=s.id where s.table_name='invoices' and s.row_id=${id}`;
        return row!;
      }
      const alt = await entwurf();
      await sql`update invoices set status='final', number='2026-001', locked_at=now() where id=${alt}`;
      const altstand = await siegel(alt);
      expect(altstand.format).toBe(3);

      bis(seitKostenstellen + 1);
      await migrate(drizzle(sql), { migrationsFolder: vorher });
      expect(await siegel(alt)).toEqual(altstand);
      expect(
        await sql`select actor from audit_log where table_name='seal_formats' and new_value->>'table_name'='invoices'
        and new_value->>'format'='4'`,
      ).toEqual([{ actor: "system:migration" }]);

      const [k1, k2] = await sql<{ id: string }[]>`insert into cost_centers (dimension, code, name, created_by)
        values ('kost1', 'A', 'Projekt A', 'test'), ('kost2', 'B', 'Vertrieb', 'test') returning id`;
      const neu = await entwurf();
      await sql`update invoice_lines set kost1_id=${k1!.id}, kost2_id=${k2!.id} where invoice_id=${neu}`;
      await sql`update invoices set default_kost1_id=${k1!.id}, default_kost2_id=${k2!.id},
        status='final', number='2026-002', locked_at=now() where id=${neu}`;
      const neustand = await siegel(neu);
      expect(neustand.format).toBe(4);
      expect(JSON.parse(neustand.body)).toMatchObject({
        default_kost1_id: k1!.id,
        default_kost2_id: k2!.id,
        invoice_lines: [{ kost1_id: k1!.id, kost2_id: k2!.id }],
        invoice_taxes: [{ base: 30000 }],
        invoice_attachments: [{ filename: "anhang.pdf" }],
      });
      await expect(sql`update invoice_lines set kost2_id=null where invoice_id=${neu}`).rejects.toThrow();
      await expect(sql`update invoices set default_kost1_id=null where id=${neu}`).rejects.toThrow();
      expect(await sql`select * from haben_integrity_problems()`).toEqual([]);
    } finally {
      await sql.end();
      rmSync(vorher, { recursive: true });
    }
  }, 120_000);
});
