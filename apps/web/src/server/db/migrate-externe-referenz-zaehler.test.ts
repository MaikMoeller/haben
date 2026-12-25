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

describe.skipIf(!testDatabaseUrl)("Zähler neben der externen Referenz (#1315, Postgres)", () => {
  it("vorhandene Rechnungen bekommen 0, ihre Siegel bleiben, und der eindeutige Index zählt den Zähler mit", async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await admin`drop database if exists ${admin(name)} with (force)`;
      await admin`create database ${admin(name)}`;
    } finally {
      await admin.end();
    }
    const journal = JSON.parse(readFileSync(join(migrations, "meta/_journal.json"), "utf8"));
    const vorher = mkdtempSync(join(tmpdir(), "haben-migration-externe-referenz-"));
    const sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    try {
      kopiereMigrationen(migrations, vorher);
      const schritt = journal.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith("_externe_referenz_zaehler"));
      expect(schritt).toBeGreaterThan(0);
      const bis = (ende: number) => writeFileSync(join(vorher, "meta/_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, ende) }));
      bis(schritt);
      await migrate(drizzle(sql), { migrationsFolder: vorher });

      type Werte = { source?: string; externalId?: string; number?: string; correctsId?: string; zaehler?: number };
      async function rechnung({ source, externalId, number, correctsId, zaehler }: Werte) {
        const [row] = await sql<{ id: string }[]>`insert into invoices ${sql({
          kind: correctsId ? "storno" : "rechnung",
          corrects_id: correctsId ?? null,
          reduction_rule: correctsId ? "rueckgewaehr" : null,
          issue_date: "2026-12-01",
          due_date: "2026-12-15",
          net: 30_000,
          tax: 0,
          gross: 30_000,
          pdf: Buffer.from("%PDF Test"),
          external_source: source ?? null,
          external_id: externalId ?? null,
          ...(zaehler === undefined ? {} : { external_sequence: zaehler }),
        })} returning id`;
        await sql`insert into invoice_lines (invoice_id, position, description, quantity, unit, unit_price, tax_rate, net)
          values (${row!.id}, 1, 'Leistung', 1000, 'Psch.', 30000, 0, 30000)`;
        await sql`insert into invoice_taxes (invoice_id, rate, base, tax) values (${row!.id}, 0, 30000, 0)`;
        if (number) await sql`update invoices set status = 'final', number = ${number}, locked_at = now() where id = ${row!.id}`;
        return row!.id;
      }
      const etsy = (externalId: string) => ({ source: "etsy", externalId });
      await rechnung(etsy("entwurf"));
      await rechnung({ ...etsy("offen"), number: "2026-001" });
      const storniert = await rechnung({ ...etsy("storniert"), number: "2026-002" });
      await rechnung({ correctsId: storniert, number: "2026-003" });
      await rechnung({ number: "2026-004" });
      await rechnung({});
      await rechnung({});
      const zeilen = () => sql`select to_jsonb(i) - 'external_sequence' as zeile from invoices i order by id`;
      const siegel = () => sql`select s.id, s.format, s.digest, d.body from seals s join seal_documents d on d.seal_id = s.id order by s.id`;
      const kette = async () => (await sql<{ n: number }[]>`select count(*)::int as n from audit_log where table_name = 'invoices'`)[0]!.n;
      const alt = { zeilen: await zeilen(), siegel: await siegel(), kette: await kette() };
      expect(alt.siegel).toHaveLength(4);

      bis(schritt + 1);
      await migrate(drizzle(sql), { migrationsFolder: vorher });
      expect({ zeilen: await zeilen(), siegel: await siegel(), kette: await kette() }).toEqual(alt);
      expect(await sql`select external_sequence as zaehler, count(*)::int as n from invoices group by 1`).toEqual([{ zaehler: 0, n: 7 }]);
      expect(await sql`select * from haben_integrity_problems()`).toEqual([]);

      // Derselbe Zähler ist weiter vergeben, der nächste nicht; ohne Referenz greift der Index nicht
      await expect(rechnung(etsy("storniert"))).rejects.toMatchObject({ constraint_name: "invoices_external_ref" });
      const neu = await rechnung({ ...etsy("storniert"), zaehler: 1, number: "2026-005" });
      await expect(rechnung({ ...etsy("storniert"), zaehler: 1 })).rejects.toMatchObject({ constraint_name: "invoices_external_ref" });
      await rechnung({});
      // Neue Siegel schließen den Zähler ein, festgeschrieben ändert ihn niemand mehr
      const [dokument] = await sql<{ body: string }[]>`select d.body from seals s join seal_documents d on d.seal_id = s.id where s.row_id = ${neu}`;
      expect(JSON.parse(dokument!.body)).toMatchObject({ external_id: "storniert", external_sequence: 1 });
      await expect(sql`update invoices set external_sequence = 2 where id = ${neu}`).rejects.toThrow();
      await expect(sql`update invoices set external_sequence = 5 where id = ${storniert}`).rejects.toThrow();
      expect(await sql`select * from haben_integrity_problems()`).toEqual([]);
    } finally {
      await sql.end();
      rmSync(vorher, { recursive: true });
    }
  }, 120_000);
});
