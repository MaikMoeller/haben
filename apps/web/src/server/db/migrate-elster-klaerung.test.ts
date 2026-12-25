import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

/** Migration elster_klaerung_bestand (#2941): Eine Echtübermittlung, die beim Update laut Datenbank noch läuft, gilt als an ERiC übergeben */
describe.skipIf(!testDatabaseUrl)("Migration elster_klaerung_bestand: laufende Echtübermittlungen (Postgres)", () => {
  let sql: postgres.Sql;
  const START = "2026-12-23T09:08:00.000Z";
  const ID = {
    laeuft: "00000000-0000-4000-8000-000000000001",
    test: "00000000-0000-4000-8000-000000000002",
    unklar: "00000000-0000-4000-8000-000000000003",
  };

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const vorherFolder = mkdtempSync(join(tmpdir(), "haben-migrationen-"));
    kopiereMigrationen(MIGRATIONS, vorherFolder);
    const full = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = full.entries.findIndex((e: { tag: string }) => e.tag.endsWith("_elster_klaerung"));
    expect(idx).toBeGreaterThan(0);
    writeFileSync(join(vorherFolder, "meta", "_journal.json"), JSON.stringify({ ...full, entries: full.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: vorherFolder });
    await sql`insert into elster_jobs (id, key, operation, status, created_at) values
      (${ID.laeuft}, 'ustva.a', 'send', 'running', ${START}),
      (${ID.test}, 'ustva.b', 'test', 'running', ${START}),
      (${ID.unklar}, 'ustva.c', 'send', 'unknown', ${START})`;
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("nur die laufende Echtübermittlung gilt als übergeben, seit ihrem Start", async () => {
    expect(await sql`select id, (handed_over_at = created_at) as seit_start, status from elster_jobs order by id`).toEqual([
      { id: ID.laeuft, seit_start: true, status: "running" },
      { id: ID.test, seit_start: null, status: "running" },
      { id: ID.unklar, seit_start: null, status: "unknown" },
    ]);
  });

  it("steht im Änderungsprotokoll als Migration", async () => {
    expect(await sql`select row_id, actor from audit_log where table_name = 'elster_jobs' and action = 'UPDATE'`).toEqual([
      { row_id: ID.laeuft, actor: "system:migration" },
    ]);
  });

  it("die laufende wird beim Aufräumen unklar, nicht „nichts gesendet“, und meldet, dass man nachfragen muss", async () => {
    const { auftragStand } = await import("../modules/elster/index.ts");
    expect(await auftragStand(ID.laeuft)).toEqual({ status: "unklar", meldung: expect.stringContaining("Frag beim Empfänger nach") });
  });
});
