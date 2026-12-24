import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Kundenwechsel über die API: Mit dem Markenprofil des neuen Kunden kommen dessen Standardtexte (#245), wie im Editor */
describe.skipIf(!testDatabaseUrl)("API PATCH: Standardtexte des Markenprofils (#245)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let schemas: typeof import("./contacts-schemas.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let token: string;
  let studioKunde: string;
  let firmenKunde: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    schemas = await import("./contacts-schemas.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, text_blocks, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices,
      invoice_number_counters, quote_lines, quotes, quote_number_counters, contact_versions, contacts, letterhead_profiles, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const studio = await stammdaten.markenprofilAnlegen(actor, { name: "Studio", brand: "", email: "", phone: "", website: "", bankverbindungId: null });
    studioKunde = (await stammdaten.createContact(actor, { ...schemas.CONTACT_DEFAULTS, name: "Kunde Studio GmbH", letterheadProfileId: studio })).id;
    firmenKunde = (await stammdaten.createContact(actor, { ...schemas.CONTACT_DEFAULTS, name: "Kunde Firma GmbH" })).id;
    const baustein = (kind: "kopf" | "fuss", text: string, standardFuer: "rechnung" | "angebot", letterheadProfileId: string | null) =>
      stammdaten.createTextBlock(actor, { name: text, kind, text, contactId: null, standardFuer, letterheadProfileId });
    for (const belegart of ["rechnung", "angebot"] as const) {
      await baustein("kopf", `Für alle, ${belegart}`, belegart, null);
      await baustein("kopf", `Vom Studio, ${belegart}`, belegart, studio);
      await baustein("fuss", `Danke vom Studio, ${belegart}`, belegart, studio);
    }
    await mcp.setMcpEnabled(actor, true);
    token = (await mcp.createMcpToken({ name: "Shop", days: 30, scopes: ["rechnungen:entwuerfe", "angebote:entwuerfe"] }, new Date(), actor)).token;
  });

  async function senden(method: "POST" | "PATCH", pfad: string, body: Record<string, unknown>) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1/${pfad}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    const text = await response.text();
    expect(response.status, text).toBe(method === "POST" ? 201 : 200);
    return JSON.parse(text) as { id: string };
  }

  const lines = [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }];
  const texte = async (pfad: "rechnungen" | "angebote", id: string) =>
    (await sql`select intro, note from ${sql(pfad === "rechnungen" ? "invoices" : "quotes")} where id = ${id}`)[0];

  it.each([
    ["rechnungen", "rechnung"],
    ["angebote", "angebot"],
  ] as const)("PATCH /%s: Unveränderte Standardtexte wechseln mit dem Kunden, hin und zurück", async (pfad, belegart) => {
    const { id } = await senden("POST", pfad, { contactId: studioKunde, lines });
    expect(await texte(pfad, id)).toEqual({ intro: `Vom Studio, ${belegart}`, note: `Danke vom Studio, ${belegart}` });
    await senden("PATCH", `${pfad}/${id}`, { contactId: firmenKunde });
    expect(await texte(pfad, id)).toEqual({ intro: `Für alle, ${belegart}`, note: "" });
    await senden("PATCH", `${pfad}/${id}`, { contactId: studioKunde });
    expect(await texte(pfad, id)).toEqual({ intro: `Vom Studio, ${belegart}`, note: `Danke vom Studio, ${belegart}` });
  });

  it.each(["rechnungen", "angebote"] as const)("PATCH /%s: Eigene Texte bleiben, auch die im selben Aufruf genannten", async (pfad) => {
    const { id } = await senden("POST", pfad, { contactId: studioKunde, lines, intro: "Wie besprochen:" });
    await senden("PATCH", `${pfad}/${id}`, { contactId: firmenKunde, note: "Bis bald" });
    expect(await texte(pfad, id)).toEqual({ intro: "Wie besprochen:", note: "Bis bald" });
    // Ohne Kundenwechsel fasst PATCH die Texte nicht an
    await senden("PATCH", `${pfad}/${id}`, { serviceFrom: "2026-09-01", serviceTo: "2026-09-02" });
    expect(await texte(pfad, id)).toEqual({ intro: "Wie besprochen:", note: "Bis bald" });
  });
});
