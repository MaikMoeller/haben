import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { databaseName, withDatabase } from "./test-db-url.ts";

// Eigene Datei neben test-db.ts: test-setup.ts lädt sie vor jeder Testdatei, auch ohne Postgres, und braucht den Treiber nicht
const baseUrl = process.env.TEST_DATABASE_URL;

/** Die Datenbank dieses Workers (VITEST_POOL_ID: 1 bis maxWorkers); ohne TEST_DATABASE_URL undefined */
export const testDatabaseUrl = baseUrl && withDatabase(baseUrl, `${databaseName(baseUrl)}_${process.env.VITEST_POOL_ID ?? "1"}`);

/** Gültig für envSchema, aber auf Port 1 nimmt nichts Verbindungen an: Ein Test, der ohne TEST_DATABASE_URL doch abfragt, scheitert */
export const UNREACHABLE_DATABASE_URL = "postgres://test@127.0.0.1:1/ohne_test_database_url";

/** Belegordner des Workers, im Temp-Ordner des Laufs */
export const workerDocumentsPath = (): string => join(tmpdir(), `haben-belege-${process.env.VITEST_POOL_ID ?? "1"}`);

/**
 * Setzt die Pflichtvariablen der App auf Werte für Tests. `DATABASE_URL` aus der Umgebung (im Dev-Container die
 * Entwicklungsdatenbank, sonst aus `.env`) wird immer ersetzt: `db/index.ts` öffnet den Pool schon beim Import. Nur ein
 * gesetzter `HABEN_ENCRYPTION_KEY` bleibt.
 */
export function setTestEnv(): void {
  Object.assign(process.env, {
    DATABASE_URL: testDatabaseUrl || UNREACHABLE_DATABASE_URL,
    BETTER_AUTH_SECRET: "x".repeat(32),
    BETTER_AUTH_URL: "http://localhost:3000",
    HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY || randomBytes(32).toString("base64"),
    DOCUMENTS_DIR: workerDocumentsPath(),
  });
}
