import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Rechnungsentwurf zur Auftragsbestätigung über die REST-API (#2828): Teilmengen, Referenz und Rechnungsstand je Position */

describe.skipIf(!testDatabaseUrl)("REST-API POST /auftragsbestaetigungen/{id}/rechnung (Postgres, #2828)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let token: string;
  let confirmationId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, delivery_notes, delivery_note_drafts, order_confirmations, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    await mcp.setMcpEnabled(actor, true);
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "10001",
      name: "Händler GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const input = rechnungen.directConfirmationSchema.parse({
      contactId: contact.id,
      issueDate: "2026-10-02",
      lines: [
        { description: "Messgerät", itemNumber: "MG-100", quantity: 3_000, unit: "Stk.", unitPrice: 50_000, taxRate: 1900 },
        { description: "Wandhalter", quantity: 3_000, unit: "Stk.", unitPrice: 4_000, taxRate: 1900 },
      ],
    });
    confirmationId = (await rechnungen.createOrderConfirmation(actor, input, "2026-10-02", { id: crypto.randomUUID() })).confirmation.id;
    token = (await mcp.createMcpToken({ name: "Auslieferung", days: 30, scopes: ["rechnungen:entwuerfe", "auftragsbestaetigungen:lesen"] }, new Date(), actor))
      .token;
  });

  async function call(method: string, path: string, body?: object) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: (await response.json()) as unknown };
  }
  const path = () => `/auftragsbestaetigungen/${confirmationId}/rechnung`;

  it("Teilmenge mit Seriennummer und Referenz, danach invoiced je Position und die Rechnung in den Bezügen", async () => {
    const body = {
      quantities: [{ position: 1, quantity: 1_000 }],
      lineDetails: [{ position: 1, detail: "SN 4711" }],
      externalSource: "alfcon2",
      externalId: "AB-1-teil-1",
    };
    const created = await call("POST", path(), body);
    expect(created.status).toBe(201);
    const invoice = created.json as { id: string; status: string; lines: { description: string; detail: string; quantity: number; net: number }[] };
    expect(invoice.status).toBe("draft");
    expect(invoice.lines.map(({ description, detail, quantity, net }) => ({ description, detail, quantity, net }))).toEqual([
      { description: "Messgerät", detail: "SN 4711", quantity: 1_000, net: 50_000 },
    ]);
    // Dieselbe Referenz: dieselbe Rechnung, keine zweite
    const again = await call("POST", path(), body);
    expect([again.status, (again.json as { id: string }).id]).toEqual([200, invoice.id]);

    await rechnungen.finalizeInvoice(actor, invoice.id, (await import("../auswertungen/test-umsatz-stand.ts")).kleinunternehmerStand);
    const rest = await call("POST", path(), { externalSource: "alfcon2", externalId: "AB-1-rest" });
    expect((rest.json as { lines: { quantity: number }[] }).lines.map((l) => l.quantity)).toEqual([2_000, 3_000]);

    const detail = (await call("GET", `/auftragsbestaetigungen/${confirmationId}`)).json as {
      lines: { position: number; invoiced: number; invoicedInDrafts: number }[];
      references: { invoices: { id: string }[] };
    };
    expect(detail.lines.map(({ position, invoiced, invoicedInDrafts }) => [position, invoiced, invoicedInDrafts])).toEqual([
      [1, 1_000, 2_000],
      [2, 0, 3_000],
    ]);
    expect(detail.references.invoices.map((i) => i.id)).toEqual([invoice.id, (rest.json as { id: string }).id]);

    // Den Entwurf ändert nur Haben, sonst ginge der Bezug der Positionen verloren
    expect((await call("PATCH", `/rechnungen/${(rest.json as { id: string }).id}`, { note: "x" })).status).toBe(409);
    expect((await call("POST", path(), {})).status).toBe(409);
  });

  it("POST /rechnungen kennt den Bezug zur Bestätigung nicht", async () => {
    expect(Object.keys((await import("./schemas.ts")).lineInputSchema.shape)).not.toContain("confirmationPosition");
  });

  it("unbekannte Position und unbekannte Bestätigung", async () => {
    const wrong = await call("POST", path(), { quantities: [{ position: 9, quantity: 1_000 }] });
    expect(wrong.status).toBe(422);
    expect((wrong.json as { error: { issues: { path: string }[] } }).error.issues[0]!.path).toBe("quantities.0.position");
    expect((await call("POST", `/auftragsbestaetigungen/${crypto.randomUUID()}/rechnung`, {})).status).toBe(404);
  });
});
