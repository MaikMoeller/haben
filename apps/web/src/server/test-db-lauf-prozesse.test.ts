import { spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { testClient } from "./test-db-client.ts";
import { createTestDatabase } from "./test-db-lauf.ts";
import { withDatabase } from "./test-db-url.ts";
import { testDatabaseUrl } from "./test-umgebung.ts";

// Eigene Prozesse, weil `setup` und reset-db.ts ihre Umgebung beim Laden lesen
describe.skipIf(!testDatabaseUrl)("Datenbanken eines ganzen Laufs (Postgres)", () => {
  const url = testDatabaseUrl!;
  const praefix = `haben_lauf_${crypto.randomUUID().slice(0, 8)}_`;
  const modul = (pfad: string) => JSON.stringify(fileURLToPath(new URL(pfad, import.meta.url)));
  let admin: postgres.Sql;

  /** Kennung je Datenbank dieser Datei */
  const kennungen = async () =>
    Object.fromEntries(
      (
        await admin<{ name: string; kennung: string | null }[]>`select datname as name, shobj_description(oid, 'pg_database') as kennung
        from pg_database where starts_with(datname, ${praefix})`
      ).map(({ name, kennung }) => [name.slice(praefix.length), kennung]),
    );

  function bun(args: string[], env: Record<string, string>): string {
    const kind = spawnSync(process.execPath, args, {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      encoding: "utf8",
      env: { ...process.env, HABEN_TEST_DB_BEHALTEN: "", ...env },
    });
    expect(kind.status, kind.stdout + kind.stderr).toBe(0);
    return kind.stdout;
  }

  /** `code` als eigener Testlauf, mit `setup` und `setupTestDb` aus test-db.ts */
  const testlauf = (code: string, env: Record<string, string> = {}) =>
    bun(["-e", `const { setup, setupTestDb } = await import(${modul("./test-db.ts")}); ${code} process.exit(0);`], {
      HABEN_TEST_LAUF: "",
      HABEN_TEST_VORLAGE_JSON: "",
      TEST_DATABASE_URL: withDatabase(url, `${praefix}test`),
      VITEST_POOL_ID: "1",
      ...env,
    });

  beforeAll(() => {
    admin = testClient(withDatabase(url, "postgres"), { max: 1 });
  });
  afterEach(async () => {
    for (const kurz of Object.keys(await kennungen())) await admin`drop database if exists ${admin(praefix + kurz)} with (force)`;
  });
  afterAll(() => admin.end());

  it("klont die Datenbank eines anderen Laufs neu und löscht am Ende alles", async () => {
    const ausgabe = testlauf(`const { createTestDatabase, ownsDatabase } = await import(${modul("./test-db-lauf.ts")});
      const ende = await setup();
      const worker = process.env.TEST_DATABASE_URL + "_1";
      await createTestDatabase(worker, "${praefix}test_1", { template: "${praefix}test_vorlage", run: "anderer" });
      await (await setupTestDb()).end();
      console.log("eigene:", await ownsDatabase(worker));
      await ende();`);
    expect(ausgabe).toContain("eigene: true");
    expect(await kennungen()).toEqual({});
  }, 90_000);

  it("lässt die Vorlage zu einer übergebenen vorlage.json stehen", async () => {
    const json = join(tmpdir(), `${praefix}vorlage.json`);
    try {
      testlauf("await (await setup())();", { HABEN_TEST_VORLAGE_JSON: json });
      expect(existsSync(json)).toBe(true);
      expect(await kennungen()).toEqual({ test_vorlage: null });
    } finally {
      rmSync(json, { force: true });
    }
  }, 90_000);

  it("kennzeichnet die E2E-Datenbanken, aber nicht die von Hand angelegte", async () => {
    await createTestDatabase(url, `${praefix}e2e`, { run: null });
    for (const name of ["e2e", "gmbh_e2e"])
      bun(["e2e/reset-db.ts"], {
        HABEN_TEST_LAUF: "lauf-x",
        E2E_DATABASE_URL: withDatabase(url, `${praefix}e2e`),
        DATABASE_URL: withDatabase(url, praefix + name),
        MIGRATION_DATABASE_URL: "",
        E2E_APP_DATABASE_URL: "",
      });
    expect(await kennungen()).toEqual({ e2e: null, gmbh_e2e: "haben-testlauf:lauf-x" });
  }, 30_000);
});
