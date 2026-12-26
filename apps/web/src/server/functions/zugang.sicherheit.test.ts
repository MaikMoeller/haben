import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestCertificate } from "../modules/mail/graph/zertifikat-testhilfe.ts";
import { cookieOf } from "../sso-test-provider.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";
import { mitRumpf, type ServerFn, serverFnAufrufen } from "../test-server-fn.ts";

/*
 * Angriff mit einer fremden offenen Sitzung (#3937), aus der unabhängigen Sicherheitsprüfung: Wer an das Cookie eines
 * Inhabers kommt, legt damit keine Einladung, keinen Passwortlink, kein API-Token und kein neues Ziel für Daten an und sperrt oder entfernt keinen
 * Inhaber. Es laufen die echten Server Functions (test-server-fn.ts) mit echten Sitzungen.
 */

vi.mock("@tanstack/react-start", async (original) => {
  const echt = await original<typeof import("@tanstack/react-start")>();
  return { ...echt, createServerFn: mitRumpf(echt.createServerFn) };
});

const FNS = [
  "createInvitationFn",
  "revokeInvitationFn",
  "createPasswordLinkFn",
  "revokePasswordLinkFn",
  "changeAccountFn",
  "createMcpTokenFn",
  "revokeMcpTokenFn",
  "reactivateMcpTokenFn",
  "createWebhookFn",
  "setWebhookEnabledFn",
  "createFristenAbo",
  "revokeFristenAbo",
  "reactivateFristenAbo",
  "saveArchiveTargetFn",
  "removeArchiveTarget",
  "saveMail",
  "removeMail",
] as const;
const NEU_ANMELDEN = /ersten fünf Minuten nach der Anmeldung/;

const WEBHOOK = { url: "http://127.0.0.1:9/haken", events: ["rechnung.bezahlt"], description: "Mallory" };
const ABLAGE = {
  url: "http://127.0.0.1:9/ablage",
  fileField: "datei",
  headerName: "Authorization",
  headerValue: "Bearer eins",
  fields: [{ name: "title", value: "{nummer}" }],
  file: "original",
  linkTemplate: "",
  enabled: true,
};
const ABLAGE_WIE_GESPEICHERT = { ...ABLAGE, headerValue: "" };
const EMPFANG = { fromAddress: "rechnung@example.de", reminderTo: "erika@example.de", remindersEnabled: false, reminderDays: [] };
const SMTP = { transport: "smtp", host: "smtp.example.com", port: 465, secure: true, username: "erika", password: "eins", ...EMPFANG };
const SMTP_WIE_GESPEICHERT = { ...SMTP, password: "" };
const GUID = "11111111-2222-3333-4444-555555555555";
const GRAPH = { transport: "graph", graphTenantId: GUID, graphClientId: GUID, graphAuth: "secret", graphMailbox: "", clientSecret: "eins", ...EMPFANG };
const GRAPH_WIE_GESPEICHERT = { ...GRAPH, clientSecret: "" };
const zertifikat = makeTestCertificate();

describe.skipIf(!testDatabaseUrl)("Einladungen, Links, Tokens, Ziele und Inhaber nur mit frischer Anmeldung (Postgres)", () => {
  let sql: postgres.Sql;
  let handleAuth: typeof import("../auth.ts").handleAuth;
  let zugang: typeof import("../modules/zugang/index.ts");
  let fns: Record<(typeof FNS)[number], ServerFn>;
  let setMcpEnabled: typeof import("../modules/mcp/index.ts").setMcpEnabled;
  let startOptions: unknown;
  let setupCode: string;
  let erika: { id: string; cookie: string };
  let max: { id: string; cookie: string };
  let kanzlei: { id: string; cookie: string };
  let adresse = 1;

  async function anlegen(name: string, headers: Record<string, string>) {
    const response = await handleAuth(
      new Request("http://localhost:3000/api/auth/sign-up/email", {
        method: "POST",
        headers: { origin: "http://localhost:3000", "x-forwarded-for": `127.0.7.${adresse++ % 250}`, "content-type": "application/json", ...headers },
        body: JSON.stringify({ name, email: `${name.toLowerCase()}@example.de`, password: "ein-langes-testpasswort" }),
      }),
    );
    expect(response.status).toBe(200);
    return { id: (await response.json()).user.id as string, cookie: cookieOf(response.headers) };
  }
  const einladen = async (name: string, role: "inhaber" | "steuerberatung") =>
    anlegen(name, { "x-haben-einladung": (await zugang.createInvitation(erika.id, { label: name, role })).token });
  const alsErika = (fn: keyof typeof fns, data: unknown) =>
    serverFnAufrufen(fns[fn], { method: "POST", headers: { cookie: erika.cookie }, data, startOptions });
  const angemeldetVor = (minuten: number) => sql`update session set created_at = now() - make_interval(mins => ${minuten}) where user_id = ${erika.id}`;
  const stand = async () =>
    Object.fromEntries((await sql`select name, locked_at is not null as gesperrt from "user"`).map((r) => [r.name, r.gesperrt ? "gesperrt" : "aktiv"]));

  beforeAll(async () => {
    sql = await setupTestDb();
    ({ handleAuth } = await import("../auth.ts"));
    zugang = await import("../modules/zugang/index.ts");
    ({ setMcpEnabled } = await import("../modules/mcp/index.ts"));
    fns = {
      ...(await import("./zugang.ts")),
      ...(await import("./mcp.ts")),
      ...(await import("./webhooks.ts")),
      ...(await import("./fristen.ts")),
      ...(await import("./ablage.ts")),
      ...(await import("./mail.ts")),
    } as unknown as typeof fns;
    // Lädt auch react-start/server mit seinem Speicher für die Anfrage
    startOptions = await (await import("../../start.ts")).startInstance.getOptions();
    await import("@tanstack/react-start/server");
    setupCode = (await import("../setup-code.ts")).setupCode();
  }, 60_000);

  beforeEach(async () => {
    await leeren(sql)`truncate "user", invitations, mcp_tokens, webhooks, archive_target, mail_settings, audit_log, audit_chain cascade`;
    erika = await anlegen("Erika", { "x-haben-setup-code": setupCode });
    max = await einladen("Max", "inhaber");
    kanzlei = await einladen("Kanzlei", "steuerberatung");
  });

  afterAll(async () => {
    await sql?.end();
    await (await import("../db/index.ts")).closeDatabase();
  });

  it.each([
    ["Einladung als Inhaber", "createInvitationFn", () => ({ label: "Mallory", role: "inhaber" }), "invitations"],
    ["Einladung der Steuerberatung", "createInvitationFn", () => ({ label: "Mallory", role: "steuerberatung" }), "invitations"],
    ["Link für ein neues Passwort", "createPasswordLinkFn", () => kanzlei.id, "password_reset_links"],
    ["API-Token", "createMcpTokenFn", () => ({ name: "Mallory", days: 365 }), "mcp_tokens"],
    ["Webhook", "createWebhookFn", () => WEBHOOK, "webhooks"],
    ["Ablage im Archiv", "saveArchiveTargetFn", () => ABLAGE, "archive_target"],
    ["E-Mail-Zugang", "saveMail", () => SMTP, "mail_settings"],
  ] as const)("%s: eine alte Sitzung legt nichts an, eine frische schon", async (_, fn, data, tabelle) => {
    await setMcpEnabled(erika.id, true);
    const zeilen = async () => (await sql`select 1 from ${sql(tabelle)}`).length;
    const vorher = await zeilen();
    await angemeldetVor(6);
    expect((await alsErika(fn, data())).error?.message).toMatch(NEU_ANMELDEN);
    expect(await zeilen()).toBe(vorher);
    await angemeldetVor(4);
    expect((await alsErika(fn, data())).error).toBeUndefined();
    expect(await zeilen()).toBe(vorher + 1);
  });

  it("Zurückziehen und Widerrufen gehen auch mit einer alten Sitzung", async () => {
    await setMcpEnabled(erika.id, true);
    await alsErika("createInvitationFn", { label: "Kanzlei Zwei", role: "steuerberatung" });
    await alsErika("createPasswordLinkFn", kanzlei.id);
    await alsErika("createMcpTokenFn", { name: "Shop", days: 30 });
    const [einladung] = await sql`select id from invitations where label = 'Kanzlei Zwei'`;
    const [token] = await sql`select id from mcp_tokens`;
    await angemeldetVor(60);
    expect((await alsErika("revokeInvitationFn", einladung!.id)).error).toBeUndefined();
    expect((await alsErika("revokePasswordLinkFn", kanzlei.id)).error).toBeUndefined();
    expect((await alsErika("revokeMcpTokenFn", { id: token!.id })).error).toBeUndefined();
  });

  it.each(["sperren", "entsperren", "entfernen"] as const)("eine alte Sitzung darf einen Inhaber nicht %s, eine frische schon", async (action) => {
    if (action === "entsperren") await zugang.lockAccount(erika.id, max.id);
    const vorher = await stand();
    await angemeldetVor(6);
    expect((await alsErika("changeAccountFn", { userId: max.id, action })).error?.message).toMatch(NEU_ANMELDEN);
    expect(await stand()).toEqual(vorher);
    // Andere Zugänge betrifft das nicht
    expect((await alsErika("changeAccountFn", { userId: kanzlei.id, action })).error).toBeUndefined();

    await angemeldetVor(4);
    expect((await alsErika("changeAccountFn", { userId: max.id, action })).error).toBeUndefined();
    expect((await stand()).Max).toBe({ sperren: "gesperrt", entsperren: "aktiv", entfernen: undefined }[action]);
  });

  it("Link fürs Kalender-Abo: eine alte Sitzung erzeugt keinen und ersetzt keinen, beendet das Abo aber", async () => {
    const hash = async () => (await sql`select calendar_token_hash as h from company`)[0]?.h ?? null;
    await alsErika("createFristenAbo", undefined);
    const vorher = await hash();
    expect(vorher).not.toBeNull();
    await angemeldetVor(6);
    expect((await alsErika("createFristenAbo", undefined)).error?.message).toMatch(NEU_ANMELDEN);
    expect(await hash()).toBe(vorher);
    expect((await alsErika("revokeFristenAbo", undefined)).error).toBeUndefined();
    expect(await hash()).toBeNull();
  });

  it.each([
    ["API-Token", "reactivateMcpTokenFn", "mcp_tokens"],
    ["Kalender-Abo", "reactivateFristenAbo", "company"],
  ] as const)("%s eines anderen Inhabers: eine alte Sitzung reaktiviert es nicht, eine frische schon", async (_, fn, tabelle) => {
    await setMcpEnabled(erika.id, true);
    await alsErika("createMcpTokenFn", { name: "Shop", days: 30 });
    await alsErika("createFristenAbo", undefined);
    const [token] = await sql`select id from mcp_tokens`;
    const spalten =
      tabelle === "company" ? { aus: "calendar_token_disabled_at", wer: "calendar_token_responsible_id" } : { aus: "disabled_at", wer: "responsible_id" };
    await sql`update ${sql(tabelle)} set ${sql(spalten.aus)} = now(), ${sql(spalten.wer)} = ${max.id}`;
    const deaktiviert = async () => (await sql`select ${sql(spalten.aus)} is not null as aus from ${sql(tabelle)}`)[0]!.aus;
    const data = fn === "reactivateMcpTokenFn" ? { id: token!.id } : undefined;
    await angemeldetVor(6);
    expect((await alsErika(fn, data)).error?.message).toMatch(NEU_ANMELDEN);
    expect(await deaktiviert()).toBe(true);
    await angemeldetVor(4);
    expect((await alsErika(fn, data)).error).toBeUndefined();
    expect(await deaktiviert()).toBe(false);
  });

  it.each([
    ["Ablage: andere Adresse", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE_WIE_GESPEICHERT, url: "http://127.0.0.1:9/fremd" }],
    ["Ablage: anderer Wert der Kopfzeile", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE, headerValue: "Bearer zwei" }],
    ["Ablage: andere Kopfzeile", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE_WIE_GESPEICHERT, headerName: "X-Konto" }],
    ["Ablage: anderes Zusatzfeld", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE_WIE_GESPEICHERT, fields: [{ name: "konto", value: "fremd" }] }],
    ["SMTP: anderer Server", "saveMail", SMTP, { ...SMTP_WIE_GESPEICHERT, host: "smtp.example.net" }],
    ["SMTP: anderer Port", "saveMail", SMTP, { ...SMTP_WIE_GESPEICHERT, port: 2525 }],
    ["SMTP: andere Verschlüsselung", "saveMail", SMTP, { ...SMTP_WIE_GESPEICHERT, secure: false }],
    ["SMTP: anderer Benutzer", "saveMail", SMTP, { ...SMTP_WIE_GESPEICHERT, username: "mallory" }],
    ["SMTP: neues Passwort", "saveMail", SMTP, { ...SMTP, password: "zwei" }],
    ["SMTP: anderer IMAP-Server", "saveMail", SMTP, { ...SMTP_WIE_GESPEICHERT, imapHost: "imap.example.net" }],
    ["Wechsel zu Microsoft 365", "saveMail", SMTP, GRAPH],
    ["Microsoft 365: anderer Tenant", "saveMail", GRAPH, { ...GRAPH_WIE_GESPEICHERT, graphTenantId: "fremd.example" }],
    ["Microsoft 365: andere Anwendungs-ID", "saveMail", GRAPH, { ...GRAPH_WIE_GESPEICHERT, graphClientId: "66666666-7777-8888-9999-000000000000" }],
    ["Microsoft 365: neues Secret", "saveMail", GRAPH, { ...GRAPH, clientSecret: "zwei" }],
    ["Microsoft 365: anderes Postfach", "saveMail", GRAPH, { ...GRAPH_WIE_GESPEICHERT, graphMailbox: "fremd@example.de" }],
    ["Microsoft 365: Absender als Postfach", "saveMail", GRAPH, { ...GRAPH_WIE_GESPEICHERT, fromAddress: "fremd@example.de" }],
  ] as const)("%s nur mit frischer Anmeldung", async (_, fn, gespeichert, geaendert) => {
    const zeile = async () => (await sql`select * from ${sql(fn === "saveMail" ? "mail_settings" : "archive_target")}`)[0];
    expect((await alsErika(fn, gespeichert)).error).toBeUndefined();
    const vorher = await zeile();
    await angemeldetVor(6);
    expect((await alsErika(fn, geaendert)).error?.message).toMatch(NEU_ANMELDEN);
    expect(await zeile()).toEqual(vorher);
    await angemeldetVor(4);
    expect((await alsErika(fn, geaendert)).error).toBeUndefined();
    expect(await zeile()).not.toEqual(vorher);
  });

  it.each([
    ["Ablage pausieren", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE_WIE_GESPEICHERT, enabled: false }],
    ["Ablage: immer das PDF, mit Link", "saveArchiveTargetFn", ABLAGE, { ...ABLAGE_WIE_GESPEICHERT, file: "pdf", linkTemplate: "http://127.0.0.1:9/{id}" }],
    [
      "SMTP: Absendername und Erinnerungen",
      "saveMail",
      SMTP,
      { ...SMTP_WIE_GESPEICHERT, fromName: "Erika", reminderTo: "buero@example.de", reminderDays: [3] },
    ],
    ["Microsoft 365: Absendername", "saveMail", GRAPH, { ...GRAPH_WIE_GESPEICHERT, fromName: "Erika" }],
    ["Ablage entfernen", "removeArchiveTarget", ABLAGE, undefined],
    ["E-Mail-Zugang entfernen", "removeMail", SMTP, undefined],
  ] as const)("%s geht auch mit einer alten Sitzung", async (_, fn, gespeichert, data) => {
    const speichern = gespeichert === ABLAGE ? "saveArchiveTargetFn" : "saveMail";
    expect((await alsErika(speichern, gespeichert)).error).toBeUndefined();
    await angemeldetVor(60);
    expect((await alsErika(fn, data)).error).toBeUndefined();
  });

  it.skipIf(!zertifikat)("Microsoft 365: neues Zertifikat nur mit frischer Anmeldung", async () => {
    const mitZertifikat = { ...GRAPH_WIE_GESPEICHERT, graphAuth: "certificate" };
    const fingerabdruck = async () => (await sql`select graph_thumbprint as f from mail_settings`)[0]!.f;
    expect((await alsErika("saveMail", { ...mitZertifikat, ...zertifikat })).error).toBeUndefined();
    const vorher = await fingerabdruck();
    await angemeldetVor(6);
    expect((await alsErika("saveMail", mitZertifikat)).error).toBeUndefined();
    expect((await alsErika("saveMail", { ...mitZertifikat, ...makeTestCertificate() })).error?.message).toMatch(NEU_ANMELDEN);
    expect(await fingerabdruck()).toBe(vorher);
  });

  it("Webhook pausieren geht auch mit einer alten Sitzung", async () => {
    await setMcpEnabled(erika.id, true);
    await alsErika("createWebhookFn", WEBHOOK);
    const [webhook] = await sql`select id from webhooks`;
    await angemeldetVor(60);
    expect((await alsErika("setWebhookEnabledFn", { id: webhook!.id, enabled: false })).error).toBeUndefined();
    expect((await sql`select enabled from webhooks`)[0]!.enabled).toBe(false);
  });
});
