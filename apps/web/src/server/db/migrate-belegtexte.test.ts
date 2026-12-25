import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

describe.skipIf(!testDatabaseUrl)("Migration 0555: bisherige eigene Belegtexte übernehmen (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    const name = decodeURIComponent(new URL(testDatabaseUrl!).pathname.slice(1));
    const admin = postgres(process.env.TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin`drop database if exists ${admin(name)} with (force)`;
    await admin`create database ${admin(name)}`;
    await admin.end();
    const vorher = mkdtempSync(join(tmpdir(), "haben-belegtexte-migration-"));
    kopiereMigrationen(MIGRATIONS, vorher);
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = journal.entries.findIndex((entry: { tag: string }) => entry.tag === "0555_belegtexte");
    writeFileSync(join(vorher, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: vorher });
    await sql`insert into company (id, name, zahlungssatz, schlusssatz_angebot)
      values (1, 'Testfirma', 'Bitte bis {faellig} zahlen.', '')`;
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("übernimmt eigene deutsche Texte unverändert und lässt leere Vorgaben leer", async () => {
    const [company] = await sql`select belegtexte from company where id = 1`;
    expect(company!.belegtexte).toEqual({ "rechnung.zahlung.ueberweisung": { de: "Bitte bis {faellig} zahlen." } });
    expect(await sql`select actor from audit_log where table_name = 'company' and action = 'UPDATE'`).toEqual([{ actor: "system:migration" }]);
  });
});
