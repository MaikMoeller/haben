import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appLockPid } from "../test-app-lock.ts";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

const target = vi.hoisted(() => ({ url: "" }));
vi.mock("../env.ts", () => ({ env: () => ({ DATABASE_URL: target.url }) }));
vi.mock("../sso-policy.ts", () => ({ ssoOnly: () => true }));
vi.mock("../setup-code.ts", () => ({ announceSetupCode: async () => {} }));
vi.mock("../modules/belege/index.ts", () => ({ schliesseBelegseiten: async () => {} }));
vi.mock("../sso-mode.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sso-mode.ts")>()),
  modeStartupProblem: async () => null,
}));

type Hook = () => unknown;
type Plugin = (app: unknown) => unknown;

const PLUGINS_WITH_CLOSE = ["setup-code", "belegseiten", "datenbank"];
const runningSleep = (database: postgres.Sql) =>
  database`select 1 from pg_stat_activity where query like '%pg_sleep(2)%' and state = 'active' and pid <> pg_backend_pid()`;

describe.skipIf(!testDatabaseUrl)("Herunterfahren: App-Sperre erst nach dem Pool frei (Postgres)", () => {
  let database: postgres.Sql;
  const userId = "konto-close-order";
  const issuer = "https://close-order.invalid";

  beforeAll(async () => {
    database = await setupTestDb();
    target.url = testDatabaseUrl!;
    await database`insert into "user" (id, name, email, role) values (${userId}, 'Inhaberin', 'close-order@example.invalid', null)`;
  }, 60_000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await database?.end();
  });

  // Nitro startet die Plugins in der Reihenfolge aus vite.config.ts, ohne auf sie zu warten, und ruft die close-Hooks
  // nacheinander in der Reihenfolge ihrer Anmeldung (hookable). setup-code.ts meldet seinen Hook sofort an (#3429).
  it("verweigert die SSO-Übernahme, solange beim Herunterfahren noch eine Abfrage der App läuft", async () => {
    vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const closeHooks: Hook[] = [];
    const nitroApp = { hooks: { hook: (name: string, hook: Hook) => name === "close" && closeHooks.push(hook) } };
    const config = readFileSync(new URL("../../../vite.config.ts", import.meta.url), "utf8");
    const order = [...config.matchAll(/"\.\/src\/server\/plugins\/([\w-]+)\.ts"/g)].map((match) => match[1]!);
    const withClose = order.filter((name) => PLUGINS_WITH_CLOSE.includes(name));
    expect(withClose).toHaveLength(PLUGINS_WITH_CLOSE.length);
    const plugins: Plugin[] = [];
    for (const name of withClose) plugins.push((await import(`./${name}.ts`)).default);
    const started = plugins.map((plugin) => plugin(nitroApp));
    await started[withClose.indexOf("setup-code")];
    expect(await appLockPid(database)).not.toBeNull();

    const { db } = await import("../db/index.ts");
    const { sql } = await import("drizzle-orm");
    const running = db.execute(sql`select pg_sleep(2)`).then(
      () => "fertig",
      (error: unknown) => error,
    );
    await expect.poll(async () => (await runningSleep(database)).length, { timeout: 3_000 }).toBe(1);

    // SIGTERM
    const closing = (async () => {
      for (const hook of closeHooks) await hook();
    })();
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await runningSleep(database)).length).toBe(1);
      const { ssoTakeover } = await import("../db/sso-uebernahme.ts");
      const takeover = await ssoTakeover(database, { userId, issuer, subject: "owner", apply: false }, issuer);
      expect(takeover, "Übernahme, während die App noch eine Abfrage ausführt").toMatchObject({
        ok: false,
        message: expect.stringMatching(/läuft noch/),
      });
    } finally {
      await running;
      await closing;
    }
  }, 20_000);
});
