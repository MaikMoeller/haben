import { readFileSync } from "node:fs";
import type { Server, Socket } from "node:net";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_RUNNING_LOCK } from "./db/app-lock.ts";
import { appLockPid, slowHandshakeProxy, viaProxy } from "./test-app-lock.ts";
import { setupTestDb, testDatabaseUrl } from "./test-db.ts";

const target = vi.hoisted(() => ({ url: "" }));
vi.mock("./db/index.ts", () => ({ db: {}, schema: {} }));
vi.mock("./env.ts", () => ({ env: () => ({ DATABASE_URL: target.url }) }));

/** Was die Middleware mit einer Anfrage macht, sobald das feststeht: undefined reicht sie an die Route weiter */
async function serve(): Promise<Response | undefined> {
  const { default: middleware } = await import("./app-lock-middleware.ts");
  return (await middleware({} as never)) as Response | undefined;
}

/** Ob die Sitzung der App gerade auf die Sperre wartet, weil jemand anderes sie exklusiv hält; nur in der eigenen Datenbank */
async function appLockWaiting(database: postgres.Sql): Promise<boolean> {
  const [row] = await database<{ waiting: boolean }[]>`
    select exists (select 1 from pg_locks where locktype = 'advisory' and not granted and mode = 'ShareLock'
      and database = (select oid from pg_database where datname = current_database())
      and classid = ${Math.floor(APP_RUNNING_LOCK / 2 ** 32)}::oid
      and objid = ${APP_RUNNING_LOCK % 2 ** 32}::oid and objsubid = 1) as waiting`;
  return row!.waiting;
}

/**
 * Führt `run` aus, während auf `signal` nur `listeners` hören (und was `run` selbst anmeldet); danach wieder die
 * bisherigen. So hängt nichts davon ab, ob Vitest selbst auf das Signal hört.
 */
async function withSignalListeners(signal: NodeJS.Signals, listeners: NodeJS.SignalsListener[], run: () => Promise<void>) {
  const before = process.listeners(signal);
  process.removeAllListeners(signal);
  for (const listener of listeners) process.on(signal, listener);
  try {
    await run();
  } finally {
    process.removeAllListeners(signal);
    for (const listener of before) process.on(signal, listener);
  }
}

/**
 * Hält die Sperre exklusiv wie `sso-uebernahme.ts` und `local-owner.ts`: mit pg_try_advisory_xact_lock in einer
 * Transaktion, bis `commit` sie beendet
 */
async function commandHoldingLock(url: string) {
  const command = postgres(url, { max: 1 });
  let commit!: () => void;
  const done = new Promise<void>((resolve) => (commit = resolve));
  let taken!: (free: boolean) => void;
  const lockTaken = new Promise<boolean>((resolve) => (taken = resolve));
  const transaction = command.begin(async (tx) => {
    const [lock] = await tx<{ free: boolean }[]>`select pg_try_advisory_xact_lock(${APP_RUNNING_LOCK}) as free`;
    taken(lock!.free);
    await done;
  });
  expect(await lockTaken).toBe(true);
  return {
    async commit() {
      commit();
      await transaction;
    },
    async end() {
      commit();
      await transaction.catch(() => {});
      await command.end();
    },
  };
}

// Nitro wartet nicht auf Plugins und bedient Anfragen, bevor plugins/setup-code.ts die Sperre der laufenden App hält.
// In diesem Fenster kamen SSO-Übernahme und Wiederherstellung des lokalen Inhabers an der Sperre vorbei, obwohl die App
// schon Anmeldungen annahm (#3433).
describe.skipIf(!testDatabaseUrl)("Anfragen warten auf die Sperre der laufenden App (Postgres)", () => {
  let database: postgres.Sql;
  let proxy: Server;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    database = await setupTestDb();
    proxy = await slowHandshakeProxy(new URL(testDatabaseUrl!), sockets);
  }, 60_000);

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((r) => proxy?.close(r));
    await database?.end();
  });

  it("bedient eine Anfrage, die vor dem Erwerb ankommt, erst danach", async () => {
    target.url = viaProxy(testDatabaseUrl!, proxy);
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    try {
      // Der Aufbau dauert HANDSHAKE_DELAY_MS: Wer nicht wartet, ist durch, bevor die Sperre steht
      const outcome = await serve().then(async (response) => ({ response, lockPid: await appLockPid(database) }));
      expect(outcome).toEqual({ response: undefined, lockPid: expect.any(Number) });
    } finally {
      await lock.release();
    }
  }, 15_000);

  it("bedient nichts, solange ein Befehl die Sperre exklusiv hält, und danach sofort", async () => {
    target.url = testDatabaseUrl!;
    const command = await commandHoldingLock(testDatabaseUrl!);
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    try {
      let served = false;
      const request = serve().finally(() => (served = true));
      await expect.poll(() => appLockWaiting(database), { timeout: 5_000 }).toBe(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(served).toBe(false);
      await command.commit();
      expect(await request).toBeUndefined();
      expect(await appLockPid(database)).not.toBeNull();
    } finally {
      await command.end();
      await lock.release();
    }
  }, 15_000);

  it("antwortet mit 503, wenn das Herunterfahren dem Erwerb zuvorkommt, und bricht ihn sofort ab", async () => {
    target.url = testDatabaseUrl!;
    const command = await commandHoldingLock(testDatabaseUrl!);
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    try {
      const request = serve();
      await expect.poll(() => appLockWaiting(database), { timeout: 5_000 }).toBe(true);
      const start = Date.now();
      await lock.release();
      expect(Date.now() - start).toBeLessThan(1_000);
      expect((await request)?.status).toBe(503);
      await expect(lock.held).rejects.toThrow();
      expect(await serve().then((response) => response?.status)).toBe(503);
    } finally {
      await command.end();
      await lock.release();
    }
    expect(await appLockPid(database)).toBeNull();
  }, 15_000);

  it("antwortet mit 503, wenn die Freigabe noch während des Verbindungsaufbaus kommt", async () => {
    target.url = viaProxy(testDatabaseUrl!, proxy);
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    const request = serve();
    await new Promise((r) => setTimeout(r, 300));
    await lock.release();
    expect((await request)?.status).toBe(503);
    await expect(lock.held).rejects.toThrow();
    expect(await appLockPid(database)).toBeNull();
  }, 15_000);

  // Postgres kann die Sperre gewähren, bevor der CancelRequest ankommt: Auch dann geht keine wartende Anfrage weiter
  it("antwortet mit 503, wenn der Befehl genau beim Herunterfahren committet", async () => {
    target.url = testDatabaseUrl!;
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const statuses: (number | undefined)[] = [];
    for (const _ of Array(10)) {
      const command = await commandHoldingLock(testDatabaseUrl!);
      const lock = holdAppRunningLock();
      try {
        const request = serve();
        await expect.poll(() => appLockWaiting(database), { timeout: 5_000 }).toBe(true);
        await Promise.all([command.commit(), lock.release()]);
        statuses.push((await request)?.status);
      } finally {
        await command.end();
        await lock.release();
      }
    }
    expect(statuses).toEqual(Array(10).fill(503));
    expect(await appLockPid(database)).toBeNull();
  }, 60_000);

  it("antwortet mit 503, solange niemand die Sperre angefordert hat, und schließt die Verbindung", async () => {
    const response = await serve();
    expect(response?.status).toBe(503);
    // Eine offene Verbindung hielte das Herunterfahren auf: srvx wartet auf sie
    expect(response?.headers.get("Connection")).toBe("close");
  });

  // srvx wartet beim Herunterfahren bis zu 5 Sekunden auf laufende Anfragen; erst danach laufen die close-Hooks, die den
  // Erwerb abbrechen. Wartende Anfragen sollen das Herunterfahren nicht aufhalten (#3433).
  describe("SIGTERM oder SIGINT vor dem Erwerb", () => {
    it("antwortet wartenden Anfragen sofort mit 503; den Erwerb bricht erst die Freigabe ab", async () => {
      target.url = testDatabaseUrl!;
      const command = await commandHoldingLock(testDatabaseUrl!);
      const { holdAppRunningLock } = await import("./sso-mode.ts");
      // Hört schon jemand (srvx), beendet der das Programm; die Sperre beendet nur das Warten
      await withSignalListeners("SIGTERM", [() => {}], async () => {
        const lock = holdAppRunningLock();
        try {
          const request = serve();
          await expect.poll(() => appLockWaiting(database), { timeout: 5_000 }).toBe(true);
          const start = Date.now();
          process.emit("SIGTERM", "SIGTERM");
          expect((await request)?.status).toBe(503);
          expect(Date.now() - start).toBeLessThan(200);
          expect((await serve())?.status).toBe(503);
          // Freigeben darf erst der close-Hook, nach dem Pool der App (#3430)
          expect(await appLockWaiting(database)).toBe(true);
        } finally {
          await lock.release();
          await command.end();
        }
      });
      expect(await appLockPid(database)).toBeNull();
    }, 15_000);

    it("beendet den Prozess wie ohne die Sperre, wenn sonst niemand auf das Signal hört", async () => {
      target.url = testDatabaseUrl!;
      const command = await commandHoldingLock(testDatabaseUrl!);
      const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
      const { holdAppRunningLock } = await import("./sso-mode.ts");
      await withSignalListeners("SIGINT", [], async () => {
        const lock = holdAppRunningLock();
        try {
          const request = serve();
          await expect.poll(() => appLockWaiting(database), { timeout: 5_000 }).toBe(true);
          process.emit("SIGINT", "SIGINT");
          expect(kill).toHaveBeenCalledWith(process.pid, "SIGINT");
          expect(process.listenerCount("SIGINT")).toBe(0);
          expect((await request)?.status).toBe(503);
        } finally {
          kill.mockRestore();
          await lock.release();
          await command.end();
        }
      });
    }, 15_000);

    it("hört nach dem Erwerb nicht mehr auf die Signale", async () => {
      target.url = testDatabaseUrl!;
      const count = () => [process.listenerCount("SIGTERM"), process.listenerCount("SIGINT")];
      const before = count();
      const { holdAppRunningLock } = await import("./sso-mode.ts");
      const lock = holdAppRunningLock();
      try {
        expect(count()).toEqual(before.map((n) => n + 1));
        await lock.held;
        expect(count()).toEqual(before);
      } finally {
        await lock.release();
      }
    }, 15_000);
  });
});

describe("Einbindung der Middleware (#3433)", () => {
  // Nitro liefert nur die Dateien aus public/ und /assets/** vorher aus (globale Middleware static); alles andere, auch
  // /api/health, durchläuft eine globale Middleware: ohne Methode, mit Route /** (nitro, isGlobalMiddleware)
  it("vite.config.ts meldet sie bei Nitro für alle Routen an, auch für /api/health", () => {
    const config = readFileSync(new URL("../../vite.config.ts", import.meta.url), "utf8");
    expect(config).toMatch(/\{\s*route: "\/\*\*",\s*middleware: true,\s*handler: "\.\/src\/server\/app-lock-middleware\.ts"\s*\}/);
  });
});
