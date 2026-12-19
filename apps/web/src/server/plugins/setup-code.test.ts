import type { Server, Socket } from "node:net";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { APP_RUNNING_LOCK } from "../db/app-lock.ts";
import { appLockPid, slowHandshakeProxy, viaProxy } from "../test-app-lock.ts";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

const target = vi.hoisted(() => ({ url: "" }));
const check = vi.hoisted(() => ({ result: Promise.resolve<string | null>(null) }));
vi.mock("../db/index.ts", () => ({ db: {}, schema: {} }));
vi.mock("../env.ts", () => ({ env: () => ({ DATABASE_URL: target.url }) }));
vi.mock("../sso-policy.ts", () => ({ ssoOnly: () => true }));
vi.mock("../setup-code.ts", () => ({ announceSetupCode: async () => {} }));
// Nur die Prüfung der Betriebsart ist ersetzt (sie bräuchte den Pool); die App-Sperre ist die echte aus sso-mode.ts
vi.mock("../sso-mode.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sso-mode.ts")>()),
  modeStartupProblem: () => check.result,
}));

type Hook = () => unknown;

const fakeNitroApp = () => {
  const closeHooks: Hook[] = [];
  return { closeHooks, nitroApp: { hooks: { hook: (name: string, hook: Hook) => name === "close" && closeHooks.push(hook) } } };
};

async function startPlugin(nitroApp: unknown): Promise<void> {
  const { default: plugin } = await import("./setup-code.ts");
  return (plugin as unknown as (app: unknown) => Promise<void>)(nitroApp);
}

/** Ein Versprechen für die Prüfung der Betriebsart, das erst auf Zuruf fertig wird */
function pendingCheck(): () => void {
  let finish!: () => void;
  check.result = new Promise((resolve) => (finish = () => resolve(null)));
  return finish;
}

describe.skipIf(!testDatabaseUrl)("Startprüfung und Herunterfahren (Postgres)", () => {
  let database: postgres.Sql;
  let proxy: Server;
  const sockets: Socket[] = [];
  let firstConnection!: Promise<void>;

  beforeAll(async () => {
    database = await setupTestDb();
    let accepted!: () => void;
    firstConnection = new Promise((resolve) => (accepted = resolve));
    proxy = await slowHandshakeProxy(new URL(testDatabaseUrl!), sockets, () => accepted());
    target.url = viaProxy(testDatabaseUrl!, proxy);
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
    check.result = Promise.resolve(null);
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((r) => proxy?.close(r));
    await database?.end();
  });

  // Nitro wartet nicht auf Plugins: SIGTERM kann kommen, während der erste Erwerb der App-Sperre noch auf seine
  // Verbindung wartet. Ein erst danach angemeldeter close-Hook liefe nie, und die reservierte Verbindung hielte den
  // Prozess bis zum SIGKILL am Leben (#3429).
  it("gibt die Sperre frei, wenn SIGTERM während ihres ersten Erwerbs kommt", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { closeHooks, nitroApp } = fakeNitroApp();
    const started = startPlugin(nitroApp);
    const registeredLate: Hook[] = [];
    try {
      await firstConnection;
      // SIGTERM: Nitro ruft die bis dahin angemeldeten close-Hooks
      const before = closeHooks.length;
      for (const hook of closeHooks.slice()) await hook();
      await started;
      registeredLate.push(...closeHooks.slice(before));
      expect(await appLockPid(database)).toBeNull();
      // Ein abgebrochener Erwerb beim Herunterfahren ist keine gescheiterte Startprüfung (#3433)
      expect(exit).not.toHaveBeenCalled();
      const name = new URL(testDatabaseUrl!).pathname.slice(1);
      await expect
        .poll(async () => (await database`select pid from pg_stat_activity where datname = ${name} and pid <> pg_backend_pid()`).length, {
          timeout: 6_000,
        })
        .toBe(0);
    } finally {
      for (const hook of registeredLate) await hook();
    }
  }, 20_000);

  // Mit OIDC_ONLY=true ist die Prüfung der Betriebsart eine Abfrage. Wartet sie beim SIGTERM schon auf ihre Verbindung,
  // lässt end() des Pools sie noch fertig werden: Sie gelingt erst nach den close-Hooks. Der Hook der Sperre muss also
  // vor ihr angemeldet sein.
  it("gibt die Sperre frei, wenn die Prüfung der Betriebsart erst nach SIGTERM fertig wird", async () => {
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const finishCheck = pendingCheck();
    const { closeHooks, nitroApp } = fakeNitroApp();
    const started = startPlugin(nitroApp);
    const registeredLate: Hook[] = [];
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const before = closeHooks.length;
      const closing = (async () => {
        for (const hook of closeHooks.slice()) await hook();
      })();
      finishCheck();
      await closing;
      await started;
      registeredLate.push(...closeHooks.slice(before));
      await expect.poll(() => appLockPid(database), { timeout: 3_000, interval: 100 }).toBeNull();
    } finally {
      for (const hook of registeredLate) await hook();
    }
  }, 20_000);

  it("beendet sich ohne unbehandelte Ablehnung, wenn der erste Erwerb während der Prüfung scheitert", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const url = target.url;
    target.url = "postgres://haben:haben@127.0.0.1:1/abgelehnt";
    const finishCheck = pendingCheck();
    const { closeHooks, nitroApp } = fakeNitroApp();
    try {
      const started = startPlugin(nitroApp);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      finishCheck();
      await started;
      expect(exit).toHaveBeenCalledWith(1);
      expect(String(error.mock.calls.at(-1)?.[0])).toContain("Die Startprüfung ist fehlgeschlagen (Error)");
      for (const hook of closeHooks) await hook();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
      target.url = url;
    }
  }, 20_000);

  // Hält ein Befehl die Sperre exklusiv, wartet der erste Erwerb auf das Ende seiner Transaktion und mit ihm jede Anfrage
  // (app-lock-middleware.ts). SIGTERM darf darauf nicht warten: podman stop schickt nach zehn Sekunden SIGKILL (#3433).
  it("bricht bei SIGTERM einen Erwerb ab, der auf einen Befehl mit exklusiver Sperre wartet", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = target.url;
    target.url = testDatabaseUrl!;
    const command = postgres(testDatabaseUrl!, { max: 1 });
    let commit!: () => void;
    const done = new Promise<void>((resolve) => (commit = resolve));
    let taken!: (pid: number) => void;
    const lockTaken = new Promise<number>((resolve) => (taken = resolve));
    const transaction = command.begin(async (tx) => {
      const [row] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid, pg_advisory_xact_lock(${APP_RUNNING_LOCK})`;
      taken(row!.pid);
      await done;
    });
    try {
      const commandPid = await lockTaken;
      const { closeHooks, nitroApp } = fakeNitroApp();
      const started = startPlugin(nitroApp);
      const { default: middleware } = await import("../app-lock-middleware.ts");
      const request = (middleware as unknown as (event: unknown) => Promise<Response | undefined>)({});
      // Nur in der eigenen Datenbank: Andere Worker warten womöglich gerade auch auf ihre Sperre
      const waiting = () => database`
        select 1 from pg_locks where locktype = 'advisory' and not granted and mode = 'ShareLock'
        and database = (select oid from pg_database where datname = current_database())
        and classid = ${Math.floor(APP_RUNNING_LOCK / 2 ** 32)}::oid and objid = ${APP_RUNNING_LOCK % 2 ** 32}::oid and objsubid = 1`;
      await expect.poll(async () => (await waiting()).length, { timeout: 5_000 }).toBe(1);
      // SIGTERM
      const start = Date.now();
      for (const hook of closeHooks.slice()) await hook();
      await started;
      expect(Date.now() - start).toBeLessThan(1_000);
      expect((await request)?.status).toBe(503);
      expect(exit).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      const name = new URL(testDatabaseUrl!).pathname.slice(1);
      await expect
        .poll(
          async () => (await database`select pid from pg_stat_activity where datname = ${name} and pid <> pg_backend_pid() and pid <> ${commandPid}`).length,
          { timeout: 2_000 },
        )
        .toBe(0);
    } finally {
      commit();
      await transaction.catch(() => {});
      await command.end();
      target.url = url;
    }
    expect(await appLockPid(database)).toBeNull();
  }, 20_000);
});
