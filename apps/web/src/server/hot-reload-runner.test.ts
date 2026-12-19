import { fileURLToPath } from "node:url";
import { createServer, createServerModuleRunner, type ViteDevServer } from "vite";
import type { ModuleRunner } from "vite/module-runner";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupTestDb, testDatabaseUrl } from "./test-db.ts";

// Neuladen wie im Dev-Server (#2291): Nitro wertet die Dateien dort in einem Modul-Runner von Vite mit HMR aus und
// verwirft beim Neuladen die ausgewerteten Module. Vitest selbst hat kein import.meta.hot, deshalb ein eigener Runner.
describe.skipIf(!testDatabaseUrl)("Neuladen im Modul-Runner von Vite (#2291)", () => {
  let server: ViteDevServer;
  let runner: ModuleRunner;

  beforeAll(async () => {
    await (await setupTestDb()).end();
    vi.stubEnv("DATABASE_URL", testDatabaseUrl!);
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    vi.stubEnv("HABEN_ENCRYPTION_KEY", Buffer.alloc(32).toString("base64"));
    server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL("../..", import.meta.url)),
      appType: "custom",
      logLevel: "silent",
      server: { middlewareMode: true, ws: false },
    });
    runner = createServerModuleRunner(server.environments.ssr);
    // Der erste Import wandelt alle Module um; unter der Last der vollen Suite dauerte das im Test länger als 5 Sekunden
    await runner.import("/src/server/db/index.ts");
  }, 60_000);

  afterAll(async () => {
    if (runner) await ((await runner.import("/src/server/db/index.ts")) as { closeDatabase: () => Promise<void> }).closeDatabase();
    await runner?.close();
    await server?.close();
    vi.unstubAllEnvs();
  });

  /** Wie ein volles Neuladen im Runner: alle ausgewerteten Module vergessen, die Datei neu importieren */
  async function reload<T>(path: string): Promise<T> {
    runner.evaluatedModules.clear();
    return (await runner.import(path)) as T;
  }

  it("nimmt nach dem Neuladen von db/index.ts denselben Pool", async () => {
    type DbModule = { db: { $client: unknown } };
    const first = (await runner.import("/src/server/db/index.ts")) as DbModule;
    const second = await reload<DbModule>("/src/server/db/index.ts");
    expect(second.db).not.toBe(first.db);
    expect(second.db.$client).toBe(first.db.$client);
  });

  it("fordert die App-Sperre nach dem Neuladen von sso-mode.ts nicht erneut an", async () => {
    type ModeModule = typeof import("./sso-mode.ts");
    const first = (await runner.import("/src/server/sso-mode.ts")) as ModeModule;
    const lock = first.holdAppRunningLock();
    try {
      const second = await reload<ModeModule>("/src/server/sso-mode.ts");
      expect(second.holdAppRunningLock).not.toBe(first.holdAppRunningLock);
      expect(second.holdAppRunningLock()).toBe(lock);
      // Anfragen warten im neu geladenen Modul auf dieselbe Sperre (#3433)
      expect(await second.appRunningLockHeld()).toBe(true);
    } finally {
      await lock.release();
    }
  });
});
