import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, ohneTrigger, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Kundenart am Kontakt und am Angebot (#781) über die REST-API. Alle Daten sind erfunden. */

describe.skipIf(!testDatabaseUrl)("REST-API: Kundenart (Postgres, #781)", () => {
  let api: typeof import("./index.ts");
  let quotes: typeof import("../rechnungen/index.ts");
  let sql: postgres.Sql;
  let token: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, quote_lines, quotes, quote_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 21)`;
    await sql`insert into "user"(id,name,email,role) values ('test-user', 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    quotes = await import("../rechnungen/index.ts");
    const mcp = await import("../mcp/index.ts");
    await mcp.setMcpEnabled("test-user", true);
    const scopes = ["kontakte:lesen", "kontakte:schreiben", "angebote:lesen", "angebote:entwuerfe"] as const;
    token = (await mcp.createMcpToken({ name: "Kundenart", days: 30, scopes: [...scopes] }, new Date(), "test-user")).token;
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
  const anschrift = { strasse: "Hauptstraße 1", plz: "72072", ort: "Tübingen" };

  it("wird am Kontakt gesetzt und gelesen; ohne das Feld bleibt sie, einen anderen Wert lehnt die API ab", async () => {
    const neu = await call("POST", "/kontakte", { name: "Rheinpixel GmbH", ...anschrift });
    expect(neu).toMatchObject({ status: 201, body: { kundenart: "ungeklaert" } });
    const pfad = `/kontakte/${neu.body.id}`;
    expect((await call("PATCH", pfad, { kundenart: "gmbh" })).body).toMatchObject({ kundenart: "gmbh" });
    expect((await call("PATCH", pfad, { ort: "Regensburg" })).body).toMatchObject({ kundenart: "gmbh" });
    expect((await call("PATCH", pfad, { kundenart: "b2b" })).status).toBe(400);
    expect((await call("GET", pfad)).body).toMatchObject({ kundenart: "gmbh" });
    // Wechselt die Rolle zum Lieferanten, bleibt sie gespeichert
    expect((await call("PATCH", pfad, { isCustomer: false, isSupplier: true })).body).toMatchObject({ kundenart: "gmbh" });
  });

  it("steht am festgeschriebenen Angebot mit dem Stand vom Festschreiben, am Entwurf und an älteren Angeboten als null", async () => {
    const { body: kontakt } = await call("POST", "/kontakte", { name: "Mara Muster", ...anschrift, kundenart: "privatperson" });
    const entwurf = await call("POST", "/angebote", {
      contactId: kontakt.id,
      issueDate: "2026-10-01",
      validUntil: "2026-10-31",
      lines: [{ description: "Workshop", quantity: 1000, unit: "Std.", unitPrice: 9500, taxRate: 1900 }],
    });
    expect(entwurf).toMatchObject({ status: 201, body: { kundenart: null } });
    await quotes.finalizeQuote("test-user", entwurf.body.id);
    await call("PATCH", `/kontakte/${kontakt.id}`, { kundenart: "einzelunternehmen" });
    const angebot = async () => (await call("GET", `/angebote/${entwurf.body.id}`)).body;
    expect(await angebot()).toMatchObject({ kundenart: "privatperson" });
    // So steht ein Angebot da, das vor der Kundenart festgeschrieben wurde
    await ohneTrigger(sql, (tx) => tx`update quotes set buyer = buyer - 'kundenart' where id = ${entwurf.body.id}`);
    expect(await angebot()).toMatchObject({ kundenart: null });
  });

  it("nimmt am Angebot keine eigene Kundenart an", async () => {
    const { body: kontakt } = await call("POST", "/kontakte", { name: "Mara Muster", ...anschrift });
    const antwort = await call("POST", "/angebote", {
      contactId: kontakt.id,
      issueDate: "2026-10-01",
      validUntil: "2026-10-31",
      kundenart: "gmbh",
      lines: [{ description: "Workshop", quantity: 1000, unit: "Std.", unitPrice: 9500, taxRate: 1900 }],
    });
    expect(antwort.status).toBe(400);
  });
});
