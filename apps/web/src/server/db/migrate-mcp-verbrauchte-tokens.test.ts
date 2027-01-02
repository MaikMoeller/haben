import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recreateWorkerDatabase, testDatabaseUrl } from "../test-db.ts";
import { kopiereMigrationen } from "./test-migrationen-kopie.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../drizzle", import.meta.url));

describe.skipIf(!testDatabaseUrl)("Migration 0697: verbrauchte Refresh-Tokens (Postgres)", () => {
  let sql: postgres.Sql;

  beforeAll(async () => {
    await recreateWorkerDatabase();
    const vorher = mkdtempSync(join(tmpdir(), "haben-mcp-tokens-migration-"));
    kopiereMigrationen(MIGRATIONS, vorher);
    const journal = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"));
    const idx = journal.entries.findIndex((entry: { tag: string }) => entry.tag === "0697_mcp_verbrauchte_tokens");
    writeFileSync(join(vorher, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: journal.entries.slice(0, idx) }));
    sql = postgres(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    await migrate(drizzle(sql), { migrationsFolder: vorher });
    await sql`insert into mcp_tokens (name, token_hash, refresh_hash, previous_refresh_hash, prefix, scopes, expires_at) values
      ('erneuert', 'a', 'aktuell', 'voriges', 'OAuth', array['haben:lesen'], now() + interval '30 days'),
      ('neu', 'b', 'erstes', null, 'OAuth', array['haben:lesen'], now() + interval '30 days')`;
    await migrate(drizzle(sql), { migrationsFolder: MIGRATIONS });
  }, 180_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("merkt sich die vorige Generation als verbraucht und lässt die aktuellen Tokens gelten", async () => {
    expect(await sql`select u.hash, t.name from mcp_used_refresh_tokens u join mcp_tokens t on t.id = u.token_id`).toEqual([
      { hash: "voriges", name: "erneuert" },
    ]);
    expect(await sql`select name, refresh_hash, revoked_at from mcp_tokens order by name`).toEqual([
      { name: "erneuert", refresh_hash: "aktuell", revoked_at: null },
      { name: "neu", refresh_hash: "erstes", revoked_at: null },
    ]);
  });
});
