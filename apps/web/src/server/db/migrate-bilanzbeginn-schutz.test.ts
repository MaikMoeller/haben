import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));
type Befund = { art: string; tabelle: string; zeile: string | null; seq: string | null; befund: string };
const ordnen = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();

// Die Schutzmigration ergänzt einen Trigger an journal_entries. Ein schon manipulierter Bestand darf sie weder
// aufhalten noch durch neu ausgestellte Siegel unauffällig werden. Die Gegenproben ändern nur temporäre SQL-Kopien.
describe.skipIf(!testDatabaseUrl)("Bilanzbeginn-Schutzmigration mit vorhandenen Journalsiegeln (Postgres)", () => {
  let sql: postgres.Sql;
  let tag: string;
  let vorher: { befunde: Befund[]; siegel: unknown[] };
  const buchungen: { id: string; kontenrahmen: string; manipuliert: boolean }[] = [];

  const befunde = () => sql<Befund[]>`select * from haben_integrity_problems()`;
  const siegel = () => sql`select s.id, s.table_name, s.row_id, s.digest, s.format, s.columns, d.body
    from seals s join seal_documents d on d.seal_id = s.id where s.table_name = 'journal_entries' order by s.id`;

  beforeAll(async () => {
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = full.entries.findIndex((entry: { tag: string }) => entry.tag.endsWith("_bilanzbeginn_schutz"));
    expect(idx).toBeGreaterThan(0);
    tag = full.entries[idx].tag;
    const folder = mkdtempSync(join(tmpdir(), "haben-bilanzbeginn-vorher-"));
    kopiereMigrationen(MIGRATIONS, folder);
    writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));

    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    try {
      await admin`drop database if exists ${admin(name)} with (force)`;
      await admin`create database ${admin(name)}`;
    } finally {
      await admin.end();
    }
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    await migrate(drizzle(sql), { migrationsFolder: folder });
    for (const kontenrahmen of ["SKR03", "SKR04"]) {
      for (const manipuliert of [false, true]) {
        const id = await sql.begin(async (tx) => {
          const [entry] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
            values ('2025-03-10', 'Bestandsbuchung', 'manuell', gen_random_uuid(), ${kontenrahmen}) returning id`;
          const bank = kontenrahmen === "SKR03" ? "1200" : "1800";
          const erloese = kontenrahmen === "SKR03" ? "8400" : "4400";
          await tx`insert into journal_lines (entry_id, account, debit, credit)
            values (${entry!.id}, ${bank}, 12345, 0), (${entry!.id}, ${erloese}, 0, 12345)`;
          await tx`update journal_entries set locked_at = now() where id = ${entry!.id}`;
          return entry!.id as string;
        });
        buchungen.push({ id, kontenrahmen, manipuliert });
        if (manipuliert) {
          await sql.begin(async (tx) => {
            await tx`set local session_replication_role = replica`;
            await tx`update journal_entries set description = 'Schon vor dem Update manipuliert' where id = ${id}`;
          });
        }
      }
    }
    vorher = { befunde: [...(await befunde())], siegel: [...(await siegel())] };
    expect(ordnen(vorher.befunde)).toEqual(
      ordnen(
        buchungen
          .filter((entry) => entry.manipuliert)
          .map(({ id }) => ({
            art: "abgleich",
            tabelle: "journal_entries",
            zeile: id,
            seq: null,
            befund: "Tabellen weichen vom Dokument ab",
          })),
      ),
    );
    expect(vorher.siegel).toHaveLength(4);
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  it.each(["neu", "verschwunden"] as const)(
    "bricht die tatsächliche Migration bei einem %s hinzugekommenen Zustand ab",
    async (art) => {
      const folder = mkdtempSync(join(tmpdir(), "haben-bilanzbeginn-gegenprobe-"));
      kopiereMigrationen(MIGRATIONS, folder);
      const path = join(folder, `${tag}.sql`);
      const original = readFileSync(path, "utf8");
      const check = "SELECT haben_migration_check();";
      const pos = original.lastIndexOf(check);
      expect(pos).toBeGreaterThanOrEqual(0);
      const entry = buchungen.find((row) => row.manipuliert === (art === "verschwunden"))!;
      const description = art === "neu" ? "Während des Updates manipuliert" : "Bestandsbuchung";
      const angriff = `SET LOCAL session_replication_role = replica;
--> statement-breakpoint
UPDATE journal_entries SET description = '${description}' WHERE id = '${entry.id}';
--> statement-breakpoint
SET LOCAL session_replication_role = origin;
--> statement-breakpoint
`;
      writeFileSync(path, original.slice(0, pos) + angriff + original.slice(pos));
      await expect(
        migrate(drizzle(sql), { migrationsFolder: folder }).catch((error: unknown) => {
          // Drizzle kapselt den PostgreSQL-Fehler; die Gegenprobe prüft dessen konkrete Ursache.
          throw error instanceof Error && error.cause instanceof Error ? error.cause : error;
        }),
      ).rejects.toThrow(art === "neu" ? /Die Migration erzeugt 1 neue Befunde/ : /Die Migration lässt 1 Befunde verschwinden/);
      // Auch die DDL und der Angriff müssen mit dem fehlgeschlagenen Update zurückgerollt sein.
      expect(ordnen([...(await befunde())])).toEqual(ordnen(vorher.befunde));
      expect([...(await siegel())]).toEqual(vorher.siegel);
    },
    60_000,
  );

  it("behält in SKR03 und SKR04 unversehrte Siegel und bestehende Manipulationsbefunde unverändert", async () => {
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
    expect(ordnen([...(await befunde())])).toEqual(ordnen(vorher.befunde));
    expect([...(await siegel())]).toEqual(vorher.siegel);
  }, 60_000);
});
