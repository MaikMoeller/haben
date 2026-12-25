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

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

describe.skipIf(!testDatabaseUrl)("EU-Anzahlungen nach Einführung der Auftragsbestätigung (#2862, Postgres)", () => {
  it("erhält Format 2, protokolliert Format 3 und erkennt spätere Änderungen an beiden Rechnungen", async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await admin`drop database if exists ${admin(name)} with (force)`;
      await admin`create database ${admin(name)}`;
    } finally {
      await admin.end();
    }
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8"));
    const idx = full.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith("_eu_anzahlung_meldung"));
    expect(idx).toBeGreaterThan(0);
    // Die neue Migration muss den Akteur auch dann setzen, wenn sie als einzige in der Transaktion läuft.
    const previous = mkdtempSync(join(tmpdir(), "haben-migration-eu-"));
    const bis = (ende: number) => writeFileSync(join(previous, "meta/_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, ende) }));
    const sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    try {
      kopiereMigrationen(MIGRATIONS, previous);
      bis(idx);
      await migrate(drizzle(sql), { migrationsFolder: previous });
      const [ab] = await sql<{ id: string }[]>`insert into order_confirmations (number, number_year, number_counter, issue_date, document, pdf)
        values ('AB-2026-001', 2026, 1, '2026-01-10', '{}', ${Buffer.from("%PDF AB")}) returning id`;
      const rechnung = async (version: 2 | 3) => {
        const [invoice] = await sql<{ id: string }[]>`insert into invoices(issue_date,due_date,variant,net,tax,gross,pdf,order_confirmation_id)
          values('2026-12-01','2026-12-15','abschlag',30000,0,30000,${Buffer.from("%PDF Testbestand")},${ab!.id}) returning id`;
        const id = invoice!.id;
        await sql`insert into invoice_lines(invoice_id,position,description,quantity,unit,unit_price,tax_rate,net,confirmation_position)
          values(${id},1,'Anforderung',1000,'Psch.',30000,0,30000,7)`;
        await sql`insert into invoice_taxes(invoice_id,rate,base,tax) values(${id},0,30000,0)`;
        await sql`insert into invoice_attachments (invoice_id, filename, mime_type, sha256, size)
          values (${id}, 'anhang.pdf', 'application/pdf', ${"f".repeat(64)}, 10)`;
        if (version === 3) await sql`update invoices set ig_advance_on_delivery = true where id=${id}`;
        await sql`update invoices set status='final',number=${`2026-00${version}`},locked_at=now() where id=${id}`;
        return id;
      };
      const dokument = async (id: string) => {
        const [row] = await sql<
          { format: number; body: string }[]
        >`select s.*, d.body from seals s join seal_documents d on d.seal_id=s.id where s.row_id=${id}`;
        return row!;
      };
      const alt = await rechnung(2);
      const altstand = await dokument(alt);
      expect(altstand.format).toBe(2);
      expect(JSON.parse(altstand.body)).toMatchObject({ order_confirmation_id: ab!.id, invoice_lines: [{ confirmation_position: 7 }] });
      expect(JSON.parse(altstand.body)).not.toHaveProperty("ig_advance_on_delivery");
      expect(await sql`select * from haben_integrity_problems()`).toEqual([]);
      const audit = await sql`select * from audit_log order by seq`;
      bis(idx + 1);
      await migrate(drizzle(sql), { migrationsFolder: previous });
      const danach = await sql`select * from audit_log order by seq`;
      expect(danach.slice(0, audit.length)).toEqual(audit);
      expect(danach.slice(audit.length)).toMatchObject([
        { actor: "system:migration", table_name: "seal_formats", action: "INSERT", new_value: { table_name: "invoices", format: 3 } },
      ]);
      expect(await dokument(alt)).toEqual(altstand);
      expect(await sql`select ig_advance_on_delivery from invoices where id=${alt}`).toEqual([{ ig_advance_on_delivery: null }]);
      const neu = await rechnung(3);
      const neustand = await dokument(neu);
      expect(neustand.format).toBe(3);
      expect(JSON.parse(neustand.body)).toMatchObject({
        order_confirmation_id: ab!.id,
        invoice_lines: [{ confirmation_position: 7 }],
        invoice_taxes: [{ base: 30000 }],
        invoice_attachments: [{ filename: "anhang.pdf" }],
        ig_advance_on_delivery: true,
      });
      expect(await sql`select * from haben_integrity_problems()`).toEqual([]);
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role=replica`;
        await tx`update invoices set ig_advance_on_delivery = true where id=${alt}`;
        await tx`update invoices set ig_advance_on_delivery = null where id=${neu}`;
      });
      expect(await sql`select art, zeile, befund from haben_integrity_problems() order by art`).toEqual([
        { art: "abgleich", zeile: neu, befund: "Tabellen weichen vom Dokument ab" },
        { art: "siegel", zeile: alt, befund: "Spalte invoices.ig_advance_on_delivery geändert, die das Siegel nicht abdeckt" },
      ]);
    } finally {
      await sql.end();
      rmSync(previous, { recursive: true });
    }
  }, 120_000);
});
