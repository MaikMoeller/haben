import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { testClient } from "./test-db-client.ts";
import { databaseName, withDatabase } from "./test-db-url.ts";
import { recreateWorkerDatabase, testDatabaseUrl } from "./test-db.ts";
import { timedOut, waitUntilIdle } from "./test-nachlauf.ts";

interface Bericht {
  testResults: { message: string; assertionResults: { title: string; status: string; failureMessages: string[] }[] }[];
}

describe.skipIf(!testDatabaseUrl)("Nachlauf eines Tests im Zeitlimit (Postgres)", () => {
  const url = testDatabaseUrl!;

  it("lässt den nächsten Test erst beginnen, wenn der alte nicht mehr schreibt", () => {
    const wurzel = fileURLToPath(new URL("../../../../", import.meta.url));
    const bericht = join(mkdtempSync(join(tmpdir(), "nachlauf-")), "bericht.json");
    const args = [
      "--bun",
      "vitest",
      "run",
      "--config",
      "apps/web/src/server/test-fixtures/nachlauf.config.ts",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${bericht}`,
    ];
    const kind = spawnSync(process.execPath, args, {
      cwd: wurzel,
      encoding: "utf8",
      timeout: 50_000,
      env: { ...process.env, TEST_DATABASE_URL: withDatabase(url, `${databaseName(url)}_nachlauf`), VITEST_POOL_ID: "" },
    });
    const { testResults } = JSON.parse(readFileSync(bericht, "utf8")) as Bericht;
    const ergebnisse = testResults.flatMap(({ assertionResults }) => assertionResults);
    expect(Object.fromEntries(ergebnisse.map(({ title, status }) => [title, status])), kind.stdout + kind.stderr).toEqual({
      "Test im Zeitlimit": "failed",
      "Test danach": "passed",
      "läuft nicht": "skipped",
      "Test nach beforeAll": "passed",
      "Test mit afterEach": "failed",
      "Test nach afterEach": "passed",
    });
    expect(ergebnisse.find(({ title }) => title === "Test im Zeitlimit")?.failureMessages.join()).toContain("timed out in 100ms");
    // Eine Datei, die schon beim Laden scheitert, meldet nur ihre eigene Ursache
    expect(testResults.map(({ message }) => message).join()).toContain("Ursache beim Laden");
    expect(kind.stdout + kind.stderr).not.toContain("Unhandled Error");
  }, 60_000);

  it("wartet auch auf eine Abfrage, die die Datenbank über `postgres` anlegt oder klont", async () => {
    const admin = testClient(withDatabase(url, "postgres"), { max: 1 });
    try {
      // Steht für ein langsames `create database`: aktiv in `postgres`, mit dem Namen in der Abfrage
      const klonen = admin.unsafe(`select pg_sleep(1.5) as "${databaseName(url)}"`).execute();
      expect(await waitUntilIdle(url, { quiet: 0.4, max: 1 })).toBe(false);
      await klonen;
    } finally {
      await admin.end();
    }
  });

  it("erkennt kurze Abfragen, die zwischen zwei Blicken beginnen und enden", async () => {
    await recreateWorkerDatabase();
    const sql = testClient(url, { max: 1 });
    const ende = Date.now() + 2_000;
    const kurzeAbfragen = (async () => {
      while (Date.now() < ende) {
        await sql`select 1`;
        await new Promise((fertig) => setTimeout(fertig, 150));
      }
    })();
    try {
      expect(await waitUntilIdle(url, { quiet: 0.4, max: 1 })).toBe(false);
    } finally {
      await kurzeAbfragen;
      await sql.end();
    }
  }, 30_000);

  it("gibt nach der Höchstdauer auf, solange eine Transaktion offen ist, und wartet sonst nur kurz", async () => {
    await recreateWorkerDatabase();
    const sql = testClient(url, { max: 1 });
    try {
      await sql.begin(async (tx) => {
        await tx`select 1`;
        expect(await waitUntilIdle(url, { quiet: 0.4, max: 1 })).toBe(false);
      });
      expect(await waitUntilIdle(url, { quiet: 0.4, max: 10 })).toBe(true);
    } finally {
      await sql.end();
    }
  }, 30_000);
});

describe("timedOut", () => {
  it.each([
    ["Test timed out in 5000ms.\nIf this is a long-running test, …", true],
    ["Hook timed out in 10000ms.", true],
    ["expected 1 to be 2", false],
    ["Warteschlange: Test timed out in 5000ms.", false],
  ])("%s → %s", (message, erwartet) => {
    expect(timedOut([{ message }])).toBe(erwartet);
  });

  it("kennt Tests ohne Fehler", () => {
    expect(timedOut(undefined)).toBe(false);
  });
});
