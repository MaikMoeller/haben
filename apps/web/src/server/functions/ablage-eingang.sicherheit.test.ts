import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cookieOf } from "../sso-test-provider.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";
import { mitRumpf, type ServerFn, serverFnAufrufen } from "../test-server-fn.ts";

/** Sicherheitsprüfung zu #1859 mit echten Sitzungen: Schalter der Eingangsdokumente und die verschobenen Verrechnungen */
vi.mock("@tanstack/react-start", async (original) => {
  const echt = await original<typeof import("@tanstack/react-start")>();
  return { ...echt, createServerFn: mitRumpf(echt.createServerFn) };
});

const ZIEL = {
  url: "http://127.0.0.1:9/ablage",
  fileField: "datei",
  headerName: "",
  headerValue: "",
  fields: [],
  file: "original",
  linkTemplate: "",
  enabled: true,
  incoming: false,
};
const ID = "11111111-2222-4333-8444-555555555555";
const ROLLEN = ["steuerberatung", "vertrieb"] as const;

describe.skipIf(!testDatabaseUrl)("Eingangsdokumente im Archiv: Rechte (Postgres)", () => {
  let sql: postgres.Sql;
  let fns: Record<string, ServerFn>;
  let startOptions: unknown;
  const cookies: Record<string, string> = {};
  const rufe = (wer: string, fn: string, data: unknown, method: "GET" | "POST" = "POST") =>
    serverFnAufrufen(fns[fn]!, { method, headers: wer ? { cookie: cookies[wer]! } : {}, data, startOptions });
  const angemeldetVor = (minuten: number) => sql`update session set created_at = now() - make_interval(mins => ${minuten})`;
  const eingang = async () => (await sql`select incoming from archive_target`)[0]?.incoming;

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate "user", session, account, invitations, archive_target, company cascade`;
    await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', 'SKR03')`;
    const { handleAuth } = await import("../auth.ts");
    const zugang = await import("../modules/zugang/index.ts");
    fns = { ...(await import("./ablage.ts")), ...(await import("./beleg-verrechnung.ts")) } as unknown as typeof fns;
    startOptions = await (await import("../../start.ts")).startInstance.getOptions();
    await import("@tanstack/react-start/server");
    const anlegen = async (name: string, headers: Record<string, string>) => {
      const response = await handleAuth(
        new Request("http://localhost:3000/api/auth/sign-up/email", {
          method: "POST",
          headers: { origin: "http://localhost:3000", "x-forwarded-for": "127.0.8.1", "content-type": "application/json", ...headers },
          body: JSON.stringify({ name, email: `${name}@example.de`, password: "ein-langes-testpasswort" }),
        }),
      );
      expect(response.status).toBe(200);
      cookies[name] = cookieOf(response.headers);
      return (await response.json()).user.id as string;
    };
    const inhaber = await anlegen("inhaber", { "x-haben-setup-code": (await import("../setup-code.ts")).setupCode() });
    for (const role of ROLLEN) await anlegen(role, { "x-haben-einladung": (await zugang.createInvitation(inhaber, { label: role, role })).token });
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await angemeldetVor(1);
    await leeren(sql)`truncate archive_target cascade`;
    expect((await rufe("inhaber", "saveArchiveTargetFn", ZIEL)).error).toBeUndefined();
  });

  it("schaltet Eingangsdokumente mit einer alten Sitzung nicht ein, mit einer frischen schon", async () => {
    await angemeldetVor(6);
    expect((await rufe("inhaber", "saveArchiveTargetFn", { ...ZIEL, incoming: true })).error?.message).toMatch(/ersten fünf Minuten/);
    expect(await eingang()).toBe(false);
    // Auch nicht in zwei Schritten über die pausierte Ablage
    expect((await rufe("inhaber", "saveArchiveTargetFn", { ...ZIEL, enabled: false })).error).toBeUndefined();
    expect((await rufe("inhaber", "saveArchiveTargetFn", { ...ZIEL, enabled: false, incoming: true })).error?.message).toMatch(/ersten fünf Minuten/);
    expect(await eingang()).toBe(false);
    await angemeldetVor(4);
    expect((await rufe("inhaber", "saveArchiveTargetFn", { ...ZIEL, incoming: true })).error).toBeUndefined();
    expect(await eingang()).toBe(true);
  });

  it.each(["", ...ROLLEN])("Rolle „%s“ ändert, entfernt und startet die Ablage nicht", async (wer) => {
    for (const [fn, data] of [
      ["saveArchiveTargetFn", { ...ZIEL, incoming: true }],
      ["removeArchiveTarget", undefined],
      ["deliverArchiveNow", undefined],
    ] as const)
      expect((await rufe(wer, fn, data)).error, fn).toBeDefined();
    expect(await eingang()).toBe(false);
  });

  it.each(["", ...ROLLEN])("Rolle „%s“ verrechnet nach dem Verschieben keine Belege", async (wer) => {
    const text = wer ? /^Das darf (nur der Inhaber|dein Zugang nicht)/ : /Nicht angemeldet/;
    for (const fn of ["settleDocumentsFn", "reverseSettlementFn", "settleWithTopUpFn"]) expect((await rufe(wer, fn, {})).error?.message, fn).toMatch(text);
    const lesen = await rufe(wer, "getDocumentSettlements", ID, "GET");
    if (wer === "steuerberatung") expect(lesen.error).toBeUndefined();
    else expect(lesen.error?.message).toMatch(text);
  });
});
