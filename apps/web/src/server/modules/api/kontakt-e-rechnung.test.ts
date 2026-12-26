import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Vermerk zur E-Rechnung am Lieferanten (#4058) über die REST-API. Alle Daten sind erfunden. */

describe.skipIf(!testDatabaseUrl)("REST-API: Vermerk zur E-Rechnung am Lieferanten (Postgres, #4058)", () => {
  let api: typeof import("./index.ts");
  let sql: postgres.Sql;
  let token: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, contact_versions, contacts cascade`;
    await sql`insert into "user"(id,name,email,role) values ('test-user', 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    const mcp = await import("../mcp/index.ts");
    await mcp.setMcpEnabled("test-user", true);
    token = (await mcp.createMcpToken({ name: "Vermerk", days: 30, scopes: ["kontakte:lesen", "kontakte:schreiben"] }, new Date(), "test-user")).token;
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function call(method: string, path: string, body?: object) {
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    );
    return { status: response.status, body: await response.json() };
  }

  it("wird gesetzt, gelesen und geleert; ohne das Feld bleibt er, einen anderen Wert lehnt die API ab", async () => {
    const neu = await call("POST", "/kontakte", { name: "Bürobedarf Schmidt KG", isCustomer: false, isSupplier: true, eInvoiceExemption: "uebergang_2027" });
    expect(neu).toMatchObject({ status: 201, body: { eInvoiceExemption: "uebergang_2027" } });
    const pfad = `/kontakte/${neu.body.id}`;
    expect((await call("PATCH", pfad, { ort: "Regensburg" })).body).toMatchObject({ eInvoiceExemption: "uebergang_2027" });
    expect((await call("PATCH", pfad, { eInvoiceExemption: "kleinunternehmer" })).body).toMatchObject({ eInvoiceExemption: "kleinunternehmer" });
    expect((await call("PATCH", pfad, { eInvoiceExemption: "immer" })).status).toBe(400);
    expect((await call("GET", pfad)).body).toMatchObject({ eInvoiceExemption: "kleinunternehmer" });
    expect((await call("PATCH", pfad, { eInvoiceExemption: null })).body).toMatchObject({ eInvoiceExemption: null });
    const versionen = await sql`select data ->> 'e_invoice_exemption' as vermerk from contact_versions where contact_id = ${neu.body.id} order by version`;
    expect(versionen.map((v) => v.vermerk)).toContain("uebergang_2027");
  });
});
