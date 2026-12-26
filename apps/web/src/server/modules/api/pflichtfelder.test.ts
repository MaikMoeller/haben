import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Pflichtfelder am Artikel über die REST-API (#1142): am Artikel lesen und setzen, Werte je Position, 422 beim Festschreiben
describe.skipIf(!testDatabaseUrl)("Pflichtfelder am Artikel über die REST-API (#1142)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let contactId: string;
  let token: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices,
      invoice_number_counters, articles, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    await mcp.setMcpEnabled(actor, true);
    token = await neuesToken(["kontakte:schreiben", "artikel:schreiben", "rechnungen:entwuerfe"]);
    const kunde = { name: "Erika Käuferin", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    contactId = (await call("POST", "/kontakte", kunde)).json.id;
  }, 30_000);

  const neuesToken = async (scopes: string[], patch: object = {}) =>
    (await mcp.createMcpToken({ name: "Shop", days: 30, scopes, ...patch } as Parameters<typeof mcp.createMcpToken>[0], new Date(), actor)).token;

  async function call(method: string, path: string, body?: unknown, mit = token) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${mit}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, json: await response.json() };
  }

  const artikel = { number: "NB-14", description: "Notebook 14 Zoll", unit: "Stk.", unitPrice: 149_900, taxRate: 1900 };
  const position = (patch: object = {}) => ({
    description: artikel.description,
    itemNumber: "NB-14",
    quantity: 1000,
    unit: "Stk.",
    unitPrice: 149_900,
    taxRate: 1900,
    ...patch,
  });
  const rechnung = (lines: object[], patch: object = {}) => ({
    contactId,
    paymentMethod: "bereits_bezahlt",
    paidVia: "eBay",
    paidOn: "2026-11-02",
    issueDate: "2026-11-02",
    serviceFrom: "2026-11-02",
    note: "",
    lines,
    ...patch,
  });
  const beschreibungen = (json: { lines: { detail: string }[] }) => json.lines.map((line) => line.detail);

  it("Artikel: anlegen, lesen und ändern mit Pflichtfeldern; ohne Angabe keine, ein anderes PATCH lässt sie stehen", async () => {
    const angelegt = await call("POST", "/artikel", { ...artikel, requiredFields: ["Seriennummer"] });
    expect(angelegt).toMatchObject({ status: 201, json: { requiredFields: ["Seriennummer"] } });
    expect((await call("PATCH", `/artikel/${angelegt.json.id}`, { note: "x" })).json).toMatchObject({ requiredFields: ["Seriennummer"] });
    expect((await call("GET", `/artikel/${angelegt.json.id}`)).json).toMatchObject({ requiredFields: ["Seriennummer"] });
    expect((await call("PATCH", `/artikel/${angelegt.json.id}`, { requiredFields: [] })).json).toMatchObject({ requiredFields: [] });
    expect((await call("POST", "/artikel", { ...artikel, number: "M-1" })).json).toMatchObject({ requiredFields: [] });
  });

  it("Artikel: 422 ohne Artikelnummer, 400 bei einem Namen, der nicht geht", async () => {
    const ohneNummer = await call("POST", "/artikel", { ...artikel, number: "", requiredFields: ["Seriennummer"] });
    expect(ohneNummer).toMatchObject({ status: 422, json: { error: { message: expect.stringContaining("Artikelnummer") } } });
    const doppelpunkt = await call("POST", "/artikel", { ...artikel, requiredFields: ["Nr.: alt"] });
    expect(doppelpunkt).toMatchObject({ status: 400, json: { error: { issues: [{ path: "requiredFields.0" }] } } });
  });

  it("Position: customFields stehen als Zeilen in detail, beim Ändern ersetzen sie die bisherigen", async () => {
    const angelegt = await call("POST", "/rechnungen", rechnung([position({ detail: "16 GB", customFields: { Seriennummer: "A1" } }), position()]));
    expect(angelegt.status, JSON.stringify(angelegt.json)).toBe(201);
    expect(beschreibungen(angelegt.json)).toEqual(["16 GB\nSeriennummer: A1", ""]);

    const [erste, zweite] = beschreibungen(angelegt.json);
    const lines = [position({ detail: erste, customFields: { Seriennummer: "A2" } }), position({ detail: zweite, customFields: { Seriennummer: "B2" } })];
    const geaendert = await call("PATCH", `/rechnungen/${angelegt.json.id}`, { lines });
    expect(beschreibungen(geaendert.json)).toEqual(["16 GB\nSeriennummer: A2", "Seriennummer: B2"]);
    // Ohne lines bleiben die Werte, wie sie sind
    expect(beschreibungen((await call("PATCH", `/rechnungen/${angelegt.json.id}`, { note: "Danke" })).json)).toEqual([
      "16 GB\nSeriennummer: A2",
      "Seriennummer: B2",
    ]);
  });

  it("Position: 400 bei Zeilenumbruch, falschem Namen und einer Beschreibung, die mit den Feldern zu lang wird", async () => {
    const pfadUndStatus = async (patch: object) => {
      const { status, json } = await call("POST", "/rechnungen", rechnung([position(patch)]));
      return [status, json.error?.issues?.[0]?.path];
    };
    expect(await pfadUndStatus({ customFields: { Seriennummer: "A\nB" } })).toEqual([400, "lines.0.customFields.Seriennummer"]);
    expect(await pfadUndStatus({ customFields: { "Nr.:": "A" } })).toEqual([400, "lines.0.customFields.Nr.:"]);
    expect(await pfadUndStatus({ customFields: { Seriennummer: "A1", seriennummer: "B2" } })).toEqual([400, "lines.0.customFields.seriennummer"]);
    expect(await pfadUndStatus({ detail: "x".repeat(1_995), customFields: { Seriennummer: "A1" } })).toEqual([400, "lines.0.customFields"]);
  });

  it("Position: 400 mit einer Meldung bei zu vielen Feldern, ohne jeden Namen zu prüfen", async () => {
    const customFields = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`a:${i}`, "x"]));
    const { status, json } = await call("POST", "/rechnungen", rechnung([position({ customFields })]));
    expect([status, json.error.issues]).toEqual([400, [{ path: "lines.0.customFields", message: "Höchstens 10 Felder" }]]);
  });

  it("Festschreiben: 422 nennt Position und Feld, nach dem Nachtragen geht es", async () => {
    await call("POST", "/artikel", { ...artikel, requiredFields: ["Seriennummer"] });
    const lines = [position({ customFields: { Seriennummer: "A1" } }), position()];
    const entwurf = await call("POST", "/rechnungen", rechnung(lines, { externalSource: "ebay", externalId: "1" }));
    expect(entwurf.status, JSON.stringify(entwurf.json)).toBe(201);
    const festschreiber = await neuesToken(["rechnungen:festschreiben"], { finalizeSource: "ebay" });
    const pfad = `/rechnungen/${entwurf.json.id}/festschreiben`;

    const abgelehnt = await call("POST", pfad, {}, festschreiber);
    expect(abgelehnt).toMatchObject({ status: 422, json: { error: { message: "Noch nicht bereit: Position 2 („Notebook 14 Zoll“): Seriennummer fehlt." } } });
    expect(await sql`select status, number from invoices`).toEqual([{ status: "draft", number: null }]);

    lines[1] = position({ customFields: { Seriennummer: "B2" } });
    await call("PATCH", `/rechnungen/${entwurf.json.id}`, { lines });
    const fertig = await call("POST", pfad, {}, festschreiber);
    expect(fertig, JSON.stringify(fertig.json)).toMatchObject({ status: 200, json: { status: "final" } });
    expect(beschreibungen(fertig.json)).toEqual(["Seriennummer: A1", "Seriennummer: B2"]);
  });

  it("Vorlage: customFields gehen beim Anlegen und Ändern in die Beschreibung", async () => {
    const vorlagen = await neuesToken(["rechnungen:vorlagen-anlegen", "rechnungen:vorlagen-bearbeiten"]);
    const vorlage = (standort: string) => ({ lines: [position({ detail: "16 GB", customFields: { Standort: standort } })] });
    const gespeichert = async () => (await sql`select lines from recurring_invoices`).map((row) => row.lines[0].detail);
    const kopf = { name: "Miete", contactId, recurrence: "P1M", nextDate: "2027-01-01" };
    const angelegt = await call("POST", "/rechnungen/wiederkehrend", { ...kopf, ...vorlage("Hamburg") }, vorlagen);
    expect([angelegt.status, await gespeichert()], JSON.stringify(angelegt.json)).toEqual([201, ["16 GB\nStandort: Hamburg"]]);
    const geaendert = await call("PATCH", `/rechnungen/wiederkehrend/${angelegt.json.id}`, vorlage("Kiel"), vorlagen);
    expect([geaendert.status, await gespeichert()]).toEqual([200, ["16 GB\nStandort: Kiel"]]);
  });
});
