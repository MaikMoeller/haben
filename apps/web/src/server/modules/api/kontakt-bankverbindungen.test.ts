import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Bankverbindungen am Kontakt (#915) über die REST-API: `iban` bleibt, wie es war, und nennt die bevorzugte */

describe.skipIf(!testDatabaseUrl)("REST-API: Bankverbindungen des Kontakts (Postgres, #915)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let token: string;

  const HAUSBANK = "DE75512108001245126199";
  const FACTORING = "DE02120300000000202051";
  const bank = (iban: string, rest: object = {}) => ({ iban, bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: false, aktiv: true, ...rest });

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, contact_versions, contacts cascade`;
    await mcp.setMcpEnabled(actor, true);
    token = (await mcp.createMcpToken({ name: "Bank", days: 30, scopes: ["kontakte:lesen", "kontakte:schreiben"] }, new Date(), actor)).token;
  });

  async function call(method: string, path: string, body?: object) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, body: await response.json() };
  }

  it("ein Client, der nur iban kennt, liest und schreibt wie bisher", async () => {
    const neu = await call("POST", "/kontakte", { name: "Netzwerk Hosting GmbH", iban: HAUSBANK });
    expect(neu.status).toBe(201);
    expect(neu.body).toMatchObject({ iban: HAUSBANK, bankverbindungen: [bank(HAUSBANK, { bevorzugt: true })] });

    const pfad = `/kontakte/${neu.body.id}`;
    expect((await call("PATCH", pfad, { ort: "Leipzig" })).body).toMatchObject({ iban: HAUSBANK });
    expect((await call("PATCH", pfad, { iban: FACTORING })).body).toMatchObject({ iban: FACTORING, bankverbindungen: [bank(FACTORING, { bevorzugt: true })] });
    expect((await call("GET", pfad)).body.iban).toBe(FACTORING);
  });

  it("nimmt die ganze Liste; iban folgt der bevorzugten, ein PATCH ohne beide Felder lässt sie stehen", async () => {
    const liste = [bank(HAUSBANK), bank(FACTORING, { bevorzugt: true, bezeichnung: "Factoring", bic: "BYLADEM1001" })];
    const neu = await call("POST", "/kontakte", { name: "Netzwerk Hosting GmbH", bankverbindungen: liste });
    expect(neu.body).toMatchObject({ iban: FACTORING, bankverbindungen: liste });
    expect((await call("PATCH", `/kontakte/${neu.body.id}`, { ort: "Leipzig" })).body).toMatchObject({ iban: FACTORING, bankverbindungen: liste });
  });

  it("PATCH mit der Liste ersetzt sie ganz; was GET liefert, lässt sich unverändert zurückschicken", async () => {
    const neu = await call("POST", "/kontakte", { name: "Netzwerk Hosting GmbH", iban: HAUSBANK });
    const pfad = `/kontakte/${neu.body.id}`;
    const liste = [bank(HAUSBANK, { aktiv: false }), bank(FACTORING, { bevorzugt: true, kontoinhaber: "Factoring Beispiel AG" })];
    expect((await call("PATCH", pfad, { bankverbindungen: liste })).body).toMatchObject({ iban: FACTORING, bankverbindungen: liste });
    const { iban, bankverbindungen } = (await call("GET", pfad)).body;
    expect((await call("PATCH", pfad, { iban, bankverbindungen })).body).toMatchObject({ iban: FACTORING, bankverbindungen: liste });
    const deaktiviert = await call("PATCH", pfad, { iban: HAUSBANK });
    expect([deaktiviert.status, JSON.stringify(deaktiviert.body)]).toEqual([422, expect.stringContaining("deaktiviert")]);
    expect((await call("PATCH", pfad, { bankverbindungen: [] })).body).toMatchObject({ iban: "", bankverbindungen: [] });
  });

  it("lehnt eine Liste ohne eindeutige bevorzugte und eine falsche Prüfziffer ab", async () => {
    const mit = (bankverbindungen: object[]) => call("POST", "/kontakte", { name: "Netzwerk Hosting GmbH", bankverbindungen });
    const zwei = await mit([bank(HAUSBANK, { bevorzugt: true }), bank(FACTORING, { bevorzugt: true })]);
    expect(zwei.status).toBe(400);
    expect(JSON.stringify(zwei.body)).toContain("Genau eine aktive Bankverbindung ist bevorzugt.");
    expect((await mit([bank("DE00512108001245126199", { bevorzugt: true })])).status).toBe(422);
    expect((await call("GET", "/kontakte")).body.total).toBe(0);
  });
});
