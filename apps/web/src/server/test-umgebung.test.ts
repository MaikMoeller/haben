import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db } from "./db/index.ts";
import { setupTestDb } from "./test-db.ts";
import { databaseName } from "./test-db-url.ts";
import { setTestEnv, testDatabaseUrl, UNREACHABLE_DATABASE_URL, workerDocumentsPath } from "./test-umgebung.ts";

const FREMD = "postgres://haben:haben@localhost:5432/echte_daten";

describe("Umgebung der Tests", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("ersetzt eine DATABASE_URL aus der Umgebung", () => {
    vi.stubEnv("DATABASE_URL", FREMD);
    setTestEnv();
    expect(process.env.DATABASE_URL).toBe(testDatabaseUrl || UNREACHABLE_DATABASE_URL);
  });

  it("setzt einen Schlüssel, wenn HABEN_ENCRYPTION_KEY leer ist wie in .env.example, und behält einen gesetzten", () => {
    vi.stubEnv("HABEN_ENCRYPTION_KEY", "");
    setTestEnv();
    const key = process.env.HABEN_ENCRYPTION_KEY!;
    expect(Buffer.from(key, "base64")).toHaveLength(32);
    setTestEnv();
    expect(process.env.HABEN_ENCRYPTION_KEY).toBe(key);
  });

  it("ersetzt den Belegordner der Umgebung", () => {
    vi.stubEnv("DOCUMENTS_DIR", "/var/lib/haben/belege");
    setTestEnv();
    expect(process.env.DOCUMENTS_DIR).toBe(workerDocumentsPath());
  });

  it("zeigt ohne TEST_DATABASE_URL auf eine Adresse, unter der keine Datenbank läuft", async () => {
    vi.stubEnv("TEST_DATABASE_URL", undefined);
    vi.stubEnv("DATABASE_URL", FREMD);
    vi.resetModules();
    const ohne = await import("./test-umgebung.ts");
    ohne.setTestEnv();
    expect(ohne.testDatabaseUrl).toBeUndefined();
    expect(new URL(process.env.DATABASE_URL!).host).toBe("127.0.0.1:1");
  });

  // belegtexte.test.ts schrieb so in die Datenbank aus DATABASE_URL, im Dev-Container die Entwicklungsdatenbank
  it.skipIf(!testDatabaseUrl)("verbindet ein statisch importiertes db mit der Datenbank des Workers", async () => {
    const client: postgres.Sql = await setupTestDb();
    try {
      expect(await db.execute(sql`select current_database() as name`)).toEqual([{ name: databaseName(testDatabaseUrl!) }]);
    } finally {
      await client.end();
    }
  });
});
