import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { andereFirmen } from "../lib/firmen.ts";
import { cookieOf, ssoTestEnv, startTestProvider, type TestProvider } from "./sso-test-provider.ts";
import { setupTestDb, testDatabaseUrl } from "./test-db.ts";

/*
 * Firma wechseln mit SSO (#3918): Der Callback merkt sich an der Sitzung nur die Firmen aus HABEN_FIRMEN, in deren
 * Inhaber-Gruppe die Person ist. Kontrollierter Anbieter wie in sso.test.ts, erfundene Firmen und Gruppen.
 */

const EIGENE = "http://localhost:3000";
const HABEN_FIRMEN = [
  `Studio Nord|${EIGENE}|haben-inhaber`,
  "Werkstatt Süd|https://sued.example.de|sued-inhaber|#B45309",
  "Atelier West|https://west.example.de|west-inhaber",
  "Lager|https://lager.example.de",
].join(";");
const LAGER = { name: "Lager", url: "https://lager.example.de" };
const SUED = { name: "Werkstatt Süd", url: "https://sued.example.de/login?anmelden=sso", farbe: "#B45309" };
const WEST = { name: "Atelier West", url: "https://west.example.de/login?anmelden=sso" };

describe.skipIf(!testDatabaseUrl)("Firmen je Sitzung im SSO-Modus (Postgres)", () => {
  let database: postgres.Sql;
  let provider: TestProvider;
  let handleAuth: typeof import("./auth.ts").handleAuth;
  let sessionUser: typeof import("./rollen.ts").sessionUser;
  let client = 1;

  const request = (path: string, cookie = "", body?: unknown) =>
    handleAuth(
      new Request(`${EIGENE}/api/auth${path}`, {
        method: body ? "POST" : "GET",
        headers: { origin: EIGENE, "x-forwarded-for": `127.3.0.${client++}`, cookie, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );

  /** Vollständige Anmeldung mit diesen Gruppen; gibt das Cookie der neuen Sitzung */
  async function anmelden(sub: string, groups: string[]): Promise<string> {
    const start = await request("/sign-in/social", "", { provider: "oidc", callbackURL: "/" });
    const url = new URL((await start.json()).url);
    const code = provider.issue(url, { sub, email: `${sub}@example.de`, groups });
    const ende = await request(`/callback/oidc?code=${code}&state=${url.searchParams.get("state")}`, cookieOf(start.headers));
    expect(ende.headers.get("location")).toBe("/");
    return cookieOf(ende.headers);
  }

  /** Was getAuthState der Oberfläche als `firmen` gibt */
  async function sichtbar(cookie: string) {
    const user = await sessionUser(new Headers({ cookie }));
    return user && andereFirmen(HABEN_FIRMEN, EIGENE, user.role, user.ssoCompanies);
  }

  beforeAll(async () => {
    provider = await startTestProvider();
    Object.assign(process.env, ssoTestEnv(provider.issuer), { HABEN_FIRMEN, OIDC_GROUP_VERTRIEB: "haben-vertrieb" });
    database = await setupTestDb();
    ({ handleAuth } = await import("./auth.ts"));
    ({ sessionUser } = await import("./rollen.ts"));
  }, 60_000);
  afterAll(async () => {
    delete process.env.HABEN_FIRMEN;
    delete process.env.OIDC_GROUP_VERTRIEB;
    await provider?.close();
    await database?.end();
    const { closeDatabase } = await import("./db/index.ts");
    await closeDatabase();
  });

  it("zeigt nur die Firmen aus den eigenen Gruppen und die Einträge ohne Gruppe", async () => {
    expect(await sichtbar(await anmelden("inhaberin", ["haben-inhaber", "familie", "sued-inhaber"]))).toEqual([SUED, LAGER]);
    expect(await sichtbar(await anmelden("nur-nord", ["haben-inhaber"]))).toEqual([LAGER]);
  });

  it("speichert keine fremde Gruppe und keine übrige Firma, auch nicht in der Antwort zur Sitzung", async () => {
    const cookie = await anmelden("inhaberin", ["haben-inhaber", "familie", "sued-inhaber"]);
    const zeilen = await database`select s.* from session s join "user" u on u.id = s.user_id where u.email = 'inhaberin@example.de'`;
    expect(zeilen.at(-1)!.sso_companies).toEqual([EIGENE, "https://sued.example.de"]);
    const antwort = await (await request("/get-session", cookie)).text();
    expect(antwort).toContain("https://sued.example.de");
    for (const text of [JSON.stringify(zeilen), antwort]) expect(text).not.toMatch(/familie|sued-inhaber|west/i);
  });

  it("nimmt eine Firma mit der nächsten Prüfung heraus, sobald die Person nicht mehr in der Gruppe ist", async () => {
    expect(await sichtbar(await anmelden("wechsel", ["haben-inhaber", "sued-inhaber", "west-inhaber"]))).toEqual([SUED, WEST, LAGER]);
    expect(await sichtbar(await anmelden("wechsel", ["haben-inhaber", "west-inhaber"]))).toEqual([WEST, LAGER]);
  });

  it("nennt eine entzogene Firma nach der nächsten Prüfung in keiner Antwort mehr, auch nicht in der Liste der Sitzungen", async () => {
    await anmelden("entzug", ["haben-inhaber", "sued-inhaber"]);
    // Die alte Sitzung ist über ihre 15 Minuten hinaus, ihre Zeile bleibt bis expires_at (7 Tage)
    await database`update session set sso_expires_at = now() - interval '1 hour' where user_id = (select id from "user" where email = 'entzug@example.de')`;
    const cookie = await anmelden("entzug", ["haben-inhaber"]);
    expect(await sichtbar(cookie)).toEqual([LAGER]);
    const sitzungen = await request("/list-sessions", cookie);
    expect(sitzungen.status).toBe(200);
    expect(await sitzungen.text()).not.toContain("https://sued.example.de");
  });

  it("nimmt eine entzogene Firma mit der nächsten Prüfung auch aus den übrigen Sitzungen der Person", async () => {
    const zweitesGeraet = await anmelden("geraete", ["haben-inhaber", "sued-inhaber"]);
    await anmelden("geraete", ["haben-inhaber"]);
    expect(await sichtbar(zweitesGeraet)).toEqual([LAGER]);
  });

  it("lässt niemanden die Firmen der eigenen Sitzung selbst setzen", async () => {
    const cookie = await anmelden("selbst", ["haben-inhaber"]);
    const antwort = await request("/update-session", cookie, { ssoCompanies: ["https://sued.example.de"] });
    expect(antwort.status).toBeGreaterThanOrEqual(400);
    expect(await sichtbar(cookie)).toEqual([LAGER]);
  });

  it.each(["steuerberatung", "vertrieb"])("merkt sich für die Rolle %s keine Firma, auch wenn die Person in einer Inhaber-Gruppe ist", async (rolle) => {
    const cookie = await anmelden(`ohne-${rolle}`, [`haben-${rolle}`, "sued-inhaber"]);
    const [zeile] =
      await database`select sso_role, sso_companies from session s join "user" u on u.id = s.user_id where u.email = ${`ohne-${rolle}@example.de`}`;
    expect(zeile).toEqual({ sso_role: rolle, sso_companies: null });
    expect(await sichtbar(cookie)).toEqual([]);
  });

  it("zeigt einer Sitzung von vor dem Update nur die Einträge ohne Gruppe, bis sie neu geprüft ist", async () => {
    const cookie = await anmelden("vor-update", ["haben-inhaber", "sued-inhaber"]);
    await database`update session set sso_companies = null where user_id = (select id from "user" where email = 'vor-update@example.de')`;
    expect(await sichtbar(cookie)).toEqual([LAGER]);
  });
});
