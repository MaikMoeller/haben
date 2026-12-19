import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/*
 * Webhooks folgen derselben Gültigkeit des Tokens wie die API, und jede Änderung am Kontakt meldet kontakt.geaendert (#3186).
 */

describe.skipIf(!testDatabaseUrl)("Webhooks: Gültigkeit des Tokens und Kontaktänderungen (Postgres)", () => {
  let api: typeof import("../api/index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let webhooks: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  let empfaenger: Empfaenger;
  const actor = "webhook-inhaber";
  const objekt = "22222222-2222-4222-8222-222222222222";
  const nordwerk = {
    kundennummer: "",
    name: "Nordwerk Software GmbH",
    strasse: "Hafenstraße 5",
    plz: "20457",
    ort: "Hamburg",
    land: "DE",
    email: "buchhaltung@nordwerk.example",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
  };

  const call = async (token: string, method: string, path: string, body?: unknown) => {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return response.status;
  };
  const melden = () => withActor(actor, (tx) => webhooks.melden(tx, "rechnung.festgeschrieben", objekt));
  const offene = async () => (await sql`select 1 from webhook_deliveries`).length;

  /** Token mit eigenem Webhook über die REST-API, wie ein n8n-Trigger ihn anlegt */
  async function tokenMitWebhook() {
    await mcp.setMcpEnabled(actor, true);
    const { token } = await mcp.createMcpToken({ name: "n8n", days: 365, scopes: ["webhooks:verwalten", "rechnungen:lesen"] }, new Date(), actor);
    expect(await call(token, "POST", "/webhooks", { url: empfaenger.url, events: ["rechnung.festgeschrieben"] })).toBe(201);
    return token;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    api = await import("../api/index.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    webhooks = await import("./index.ts");
    webhooks.setAnstossenForTests(false);
    stammdaten = await import("../stammdaten/index.ts");
    ({ withActor } = await import("../../db/actor.ts"));
    db = await import("../../db/index.ts");
    empfaenger = await empfaengerStarten();
  }, 30_000);

  afterAll(async () => {
    await empfaenger.close();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate webhook_deliveries, webhooks, mcp_calls, mcp_tokens, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    await sql`delete from "user" where id = ${actor}`;
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Inhaber', 'webhook-inhaber@example.de', 'inhaber')`;
    empfaenger.received.length = 0;
    empfaenger.status = 200;
    empfaenger.beimEmpfang = undefined;
  });

  it("meldet und sendet nichts mehr, wenn das Token deaktiviert ist (Inhaberrolle des Verantwortlichen entzogen)", async () => {
    const token = await tokenMitWebhook();
    await melden();
    expect(await offene()).toBe(1);

    // Wie disableResponsibleTokens beim Entzug der Rolle über SSO
    await db.db.update(db.schema.mcpTokens).set({ disabledAt: new Date(), disabledReason: "inhaberrolle-entzogen" });
    expect(await call(token, "GET", "/webhooks")).toBe(401);

    // Die API weist das Token ab; seine Webhooks dürfen dann auch nichts mehr bekommen
    // Vor dem Entzug vorgemerkt: geht nicht mehr hinaus
    await webhooks.zustellen();
    expect.soft(empfaenger.received).toHaveLength(0);
    // Nach dem Entzug passiert: wird nicht mehr vorgemerkt
    await melden();
    expect.soft(await offene()).toBe(1);
  });

  it("löscht mit dem Token seine Webhooks, statt sie zu Webhooks des Inhabers ohne Tokenprüfung zu machen", async () => {
    await tokenMitWebhook();
    await withActor(actor, (tx) => tx.delete(db.schema.mcpTokens));
    expect(await sql`select token_id from webhooks`).toEqual([]);
  });

  it("zeigt in den Einstellungen, dass ein Webhook mit ungültigem Token nichts bekommt", async () => {
    await tokenMitWebhook();
    expect((await webhooks.listWebhooks()).map((w) => w.zustellbar)).toEqual([true]);
    await db.db.update(db.schema.mcpTokens).set({ revokedAt: new Date() });
    expect((await webhooks.listWebhooks()).map((w) => w.zustellbar)).toEqual([false]);
  });

  it("meldet und sendet nichts mehr, wenn der Verantwortliche des Tokens gesperrt ist", async () => {
    const token = await tokenMitWebhook();
    await melden();
    expect(await offene()).toBe(1);

    await db.db.update(db.schema.user).set({ lockedAt: new Date() });
    expect(await call(token, "GET", "/webhooks")).toBe(401);

    // Vor dem Entzug vorgemerkt: geht nicht mehr hinaus
    await webhooks.zustellen();
    expect.soft(empfaenger.received).toHaveLength(0);
    // Nach dem Entzug passiert: wird nicht mehr vorgemerkt
    await melden();
    expect.soft(await offene()).toBe(1);
  });

  it("prüft den Verantwortlichen vor jeder Zustellung, auch mitten in einem Lauf", async () => {
    await tokenMitWebhook();
    await melden();
    await melden();
    // Während der ersten Zustellung verliert der Verantwortliche die Rolle; bei SSO läuft ebenso seine Bestätigung ab
    empfaenger.beimEmpfang = async () => {
      await sql`update "user" set locked_at = now() where id = ${actor}`;
    };
    await webhooks.zustellen();
    expect(empfaenger.received).toHaveLength(1);
  });

  it("meldet kontakt.geaendert, wenn Haben die IBAN aus einer Zahlung oder E-Rechnung lernt", async () => {
    await mcp.setMcpEnabled(actor, true);
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["kontakt.geaendert"] });
    const kontakt = await stammdaten.createContact(actor, nordwerk);
    expect(await withActor(actor, (tx) => stammdaten.setContactIbanIfEmpty(tx, kontakt.id, "DE02120300000000202051"))).toBe(true);
    expect(await offene()).toBe(1);
  });

  it("meldet kontakt.geaendert auch für Archivieren und eine neue Lieferanschrift", async () => {
    await mcp.setMcpEnabled(actor, true);
    await webhooks.createWebhook(actor, { url: empfaenger.url, events: ["kontakt.geaendert"] });
    const kontakt = await stammdaten.createContact(actor, nordwerk);
    await stammdaten.setContactArchived(actor, kontakt.id, true);
    expect.soft(await offene(), "nach dem Archivieren").toBe(1);
    await sql`delete from webhook_deliveries`;
    await stammdaten.setLieferanschriften(actor, kontakt.id, [
      { name: "Nordwerk Lager", strasse: "Kaistraße 2", plz: "20457", ort: "Hamburg", land: "DE", vorgabe: true },
    ]);
    expect.soft(await offene(), "nach neuer Lieferanschrift").toBe(1);
  });
});
