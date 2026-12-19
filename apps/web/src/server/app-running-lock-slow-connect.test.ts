import net, { type Server, type Socket } from "node:net";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appLockPid, lockQueryDroppingProxy, slowHandshakeProxy, viaProxy } from "./test-app-lock.ts";
import { setupTestDb, testDatabaseUrl } from "./test-db.ts";

const target = vi.hoisted(() => ({ url: "" }));
vi.mock("./db/index.ts", () => ({ db: {}, schema: {} }));
vi.mock("./env.ts", () => ({ env: () => ({ DATABASE_URL: target.url }) }));

// Unter Last in der CI dauerte der Aufbau länger als die zwei Sekunden, die die Sperre zuließ: Die Startprüfung scheiterte,
// und der Server beendete sich gleich nach dem Start (#3429).
describe.skipIf(!testDatabaseUrl)("App-Sperre bei langsamem Aufbau der Verbindung (Postgres)", () => {
  let database: postgres.Sql;
  let proxy: Server;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    database = await setupTestDb();
    proxy = await slowHandshakeProxy(new URL(testDatabaseUrl!), sockets);
    target.url = viaProxy(testDatabaseUrl!, proxy);
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((r) => proxy?.close(r));
    await database?.end();
  });

  it("nimmt die Sperre beim Start, auch wenn der Aufbau länger als zwei Sekunden dauert", async () => {
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    try {
      await lock.held;
      expect(await appLockPid(database)).not.toBeNull();
    } finally {
      await lock.release();
    }
  }, 15_000);

  // Derselbe Aufbau trifft die Versuche nach einem Abbruch: Mit zwei Sekunden scheiterte jeder, die Sperre käme nie wieder.
  it("nimmt sie nach einem Abbruch auch bei langsamem Aufbau neu", async () => {
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lock = holdAppRunningLock();
    try {
      await lock.held;
      const before = await appLockPid(database);
      expect(before).not.toBeNull();
      await database`select pg_terminate_backend(${before})`;
      await expect.poll(() => appLockPid(database), { timeout: 10_000, interval: 250 }).toSatisfy((pid: number | null) => pid !== null && pid !== before);
    } finally {
      await lock.release();
    }
  }, 20_000);

  // Verwirft das Netz die Pakete, kommt die TCP-Verbindung eines Versuchs nie zustande. end() kennt deren Socket nicht;
  // erst die Grenze des Aufbaus beendet den Versuch, und bis dahin lebt der Prozess nach SIGTERM weiter. Podman und Docker
  // schicken nach zehn Sekunden SIGKILL.
  it("beendet beim Herunterfahren auch einen Versuch, dessen TCP-Verbindung nicht zustande kommt", async () => {
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const lock = holdAppRunningLock();
    await lock.held;
    const hanging: net.Socket[] = [];
    // postgres.js baut seine Verbindungen mit net.connect auf; ein Socket ohne Ziel verbindet nie und meldet keinen Fehler
    vi.spyOn(net, "connect").mockImplementation((() => {
      const socket = new net.Socket();
      hanging.push(socket);
      return socket;
    }) as typeof net.connect);
    let stopped = false;
    try {
      await database`select pg_terminate_backend(${await appLockPid(database)})`;
      await expect.poll(() => hanging.length, { timeout: 5_000, interval: 50 }).toBeGreaterThan(0);
      await lock.release();
      stopped = true;
      await expect.poll(() => hanging.every((socket) => socket.destroyed), { timeout: 1_000, interval: 50 }).toBe(true);
    } finally {
      if (!stopped) await lock.release();
    }
  }, 20_000);

  // Ist die Abfrage der Sperre beim Herunterfahren noch unterwegs, trifft sie der Abbruch nicht; ihre Antwort käme erst mit
  // dem Ende eines Befehls, der die Sperre exklusiv hält. Darauf wartet das Herunterfahren nicht (#3433).
  it("gibt beim Herunterfahren einen Erwerb sofort auf, dessen Abfrage noch unterwegs ist", async () => {
    const dropped = { lockQuery: false };
    const dropping = await lockQueryDroppingProxy(new URL(testDatabaseUrl!), sockets, () => (dropped.lockQuery = true));
    target.url = viaProxy(testDatabaseUrl!, dropping);
    const { holdAppRunningLock } = await import("./sso-mode.ts");
    const lock = holdAppRunningLock();
    try {
      await expect.poll(() => dropped.lockQuery, { timeout: 5_000 }).toBe(true);
      const start = Date.now();
      await lock.release();
      expect(Date.now() - start).toBeLessThan(1_000);
      await expect(lock.held).rejects.toThrow();
    } finally {
      await lock.release();
      target.url = viaProxy(testDatabaseUrl!, proxy);
      await new Promise((r) => dropping.close(r));
    }
  }, 20_000);
});
