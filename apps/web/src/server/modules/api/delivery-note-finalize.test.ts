import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/** Lieferschein zur Rechnung über die REST-API anlegen und mit eigenem Recht je Quelle festschreiben (#3646) */
describe.skipIf(!testDatabaseUrl)("Lieferschein zur Rechnung über die REST-API (Postgres)", () => {
  const actor = "lieferschein-festschreiben-test";
  let sql: postgres.Sql;
  let contactId: string;
  let writer: string;
  let api: typeof import("./index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let mcp: typeof import("../mcp/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    api = await import("./index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    mcp = await import("../mcp/index.ts");
    const { createContact } = await import("../stammdaten/index.ts");
    const { CONTACT_DEFAULTS } = await import("./contacts-schemas.ts");
    await sql`insert into "user"(id, name, email, role) values (${actor}, 'Testkonto', 'konto@example.test', 'inhaber')`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, bic, bank)
      values (1, 'Lieferung Alpha', 'Prüfweg 1', '00001', 'Testort', 'firma@example.test', '123/456/78901', 'BY',
              'DE36000000000000000000', 'TESTDE00XXX', 'Testbank')`;
    contactId = (await createContact(actor, { ...CONTACT_DEFAULTS, name: "Lieferung Beta", strasse: "Prüfweg 2", plz: "00002", ort: "Testort" })).id;
    await mcp.setMcpEnabled(actor, true);
    writer = await token(["lieferscheine:entwuerfe"]);
  }, 30_000);

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate delivery_notes, delivery_note_drafts, order_confirmations, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, order_confirmation_number_counters, delivery_note_number_counters cascade`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function token(scopes: import("../mcp/index.ts").TokenScope[], finalizeSource?: string) {
    return (await mcp.createMcpToken({ name: scopes.join(), days: 30, scopes, finalizeSource }, new Date(), actor)).token;
  }

  function call(method: string, route: string, body?: unknown, bearer = writer) {
    return api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${route}`, {
        method,
        headers: { Authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  const invoiceInput = () => ({
    contactId,
    issueDate: "2026-10-02",
    serviceFrom: "2026-10-02",
    serviceTo: "2026-10-04",
    paymentTermDays: 14,
    format: "zugferd" as const,
    note: "",
    lines: [{ description: "Bausatz Alpha", quantity: 2_000, unit: "Stk.", unitPrice: 2500, taxRate: 1900 as const }],
  });

  async function invoice(extra: Partial<Parameters<typeof rechnungen.createDraft>[1]> = {}) {
    const { kleinunternehmerStand } = await import("../auswertungen/test-umsatz-stand.ts");
    const draft = await rechnungen.createDraft(actor, { ...invoiceInput(), ...extra });
    return rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /** Entwurf zur Rechnung aus der Quelle wawi, angelegt über die API */
  async function entwurf(externalId = "paket-1", extra: Record<string, unknown> = {}) {
    const rechnung = await invoice();
    const response = await call("POST", "/lieferscheine", { invoiceId: rechnung.id, externalSource: "wawi", externalId, ...extra });
    expect(response.status).toBe(201);
    return { rechnung, note: await response.json() };
  }

  const festschreiben = (id: string, bearer: string, body: unknown = {}) => call("POST", `/lieferscheine/${id}/festschreiben`, body, bearer);
  const festschreiber = (source = "wawi") => token(["lieferscheine:festschreiben"], source);
  const finals = async () => (await sql`select count(*)::int as n from delivery_notes`)[0]!.n;

  it("legt den Entwurf mit den Positionen und dem Kunden der Rechnung an; dieselbe Referenz liefert ihn wieder", async () => {
    const { rechnung, note } = await entwurf();
    expect(note).toMatchObject({
      status: "draft",
      invoiceId: rechnung.id,
      invoiceNumber: rechnung.number,
      orderConfirmationId: null,
      contactId,
      deliveryDate: "2026-10-04",
      externalSource: "wawi",
      lines: [{ position: 1, description: "Bausatz Alpha", quantity: 2_000, unit: "Stk." }],
    });
    const wieder = await call("POST", "/lieferscheine", { invoiceId: rechnung.id, externalSource: "wawi", externalId: "paket-1" });
    expect(wieder.status).toBe(200);
    expect((await wieder.json()).id).toBe(note.id);
    expect((await sql`select count(*)::int as n from delivery_note_drafts`)[0]!.n).toBe(1);
  });

  it("nimmt eigene Positionen, Daten, Hinweis und Lieferanschrift statt der Angaben der Rechnung", async () => {
    const lager = { name: "Lager Süd", strasse: "Lagerweg 7", plz: "80331", ort: "München", land: "DE" };
    const { note } = await entwurf("paket-2", {
      lines: [{ description: "Bausatz Alpha", detail: "S/N 100", quantity: 1_000, unit: "Stk." }],
      issueDate: "2026-10-05",
      deliveryDate: "2026-10-06",
      note: "Teillieferung",
      deliveryAddress: lager,
    });
    expect(note).toMatchObject({
      issueDate: "2026-10-05",
      deliveryDate: "2026-10-06",
      note: "Teillieferung",
      deliveryAddress: lager,
      lines: [{ position: 1, quantity: 1_000, detail: "S/N 100" }],
    });
  });

  it("ohne deliveryAddress gilt die Lieferanschrift der Rechnung, mit null die des Kunden", async () => {
    const lager = { name: "Lager Nord", strasse: "Lagerweg 8", plz: "20457", ort: "Hamburg", land: "DE" };
    const rechnung = await invoice({ deliveryAddress: lager });
    const anlegen = async (extra: Record<string, unknown>) => (await call("POST", "/lieferscheine", { invoiceId: rechnung.id, ...extra })).json();
    expect((await anlegen({})).deliveryAddress).toMatchObject(lager);
    expect((await anlegen({ deliveryAddress: null })).deliveryAddress).toBeNull();
  });

  it("422 mit Feld: unbekannte oder nicht festgeschriebene Rechnung und Felder anderer Arten", async () => {
    const issues = async (body: unknown) => {
      const response = await call("POST", "/lieferscheine", body);
      expect(response.status).toBe(422);
      return ((await response.json()).error.issues as { path: string }[]).map((i) => i.path);
    };
    const offen = await rechnungen.createDraft(actor, invoiceInput());
    const rechnung = await invoice();
    expect(await issues({ invoiceId: crypto.randomUUID() })).toEqual(["invoiceId"]);
    expect(await issues({ invoiceId: offen.id })).toEqual(["invoiceId"]);
    expect(await issues({ invoiceId: rechnung.id, orderConfirmationId: crypto.randomUUID() })).toEqual(["orderConfirmationId"]);
    expect(await issues({ invoiceId: rechnung.id, contactId })).toEqual(["contactId"]);
    expect(await issues({ invoiceId: rechnung.id, lines: [{ position: 1, quantity: 1_000 }] })).toEqual([
      "lines.0.position",
      "lines.0.description",
      "lines.0.unit",
    ]);
    expect((await sql`select count(*)::int as n from delivery_note_drafts`)[0]!.n).toBe(0);
  });

  it("schreibt mit dem Recht fest: Nummer, PDF, wiederholbar ohne zweite Nummer", async () => {
    const { note } = await entwurf();
    const bearer = await festschreiber();
    const response = await festschreiben(note.id, bearer);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: note.id, status: "final", number: "LS-2026-001", festgeschrieben: true });
    const wieder = await festschreiben(note.id, bearer);
    expect(wieder.status).toBe(200);
    expect(await wieder.json()).toMatchObject({ number: "LS-2026-001", festgeschrieben: false });
    expect(await finals()).toBe(1);
    const pdf = await call("GET", `/lieferscheine/${note.id}/pdf`, undefined, bearer);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    const [log] = await sql`select actor from audit_log where table_name = 'delivery_notes' order by id desc limit 1`;
    expect(log!.actor).toMatch(/^api:.*:lieferscheine:festschreiben$/);
  });

  it("zwei gleichzeitige Aufrufe: ein Beleg, beide 200", async () => {
    const { note } = await entwurf();
    const bearer = await festschreiber();
    const responses = await Promise.all([festschreiben(note.id, bearer), festschreiben(note.id, bearer)]);
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    expect((await Promise.all(responses.map((r) => r.json()))).map((b) => b.festgeschrieben).sort()).toEqual([false, true]);
    expect(await finals()).toBe(1);
  });

  it("verweigert fremde Quelle, fehlendes Recht, unbekannten Lieferschein und Felder im Body; nichts wird festgeschrieben", async () => {
    const { note } = await entwurf();
    const { note: fremd } = await entwurf("shop-1", { externalSource: "shop" });
    const bearer = await festschreiber();
    expect((await festschreiben(fremd.id, bearer)).status).toBe(403);
    expect((await festschreiben(note.id, writer)).status).toBe(403);
    // Das Recht allein legt nichts an und ändert nichts
    expect((await call("PATCH", `/lieferscheine/${note.id}`, { note: "x" }, bearer)).status).toBe(403);
    expect((await festschreiben(crypto.randomUUID(), bearer)).status).toBe(404);
    expect((await festschreiben(note.id, bearer, { senden: true })).status).toBe(400);
    expect(await finals()).toBe(0);
  });

  it("422: Lieferschein ohne externe Referenz, ohne Rechnung oder ohne Position mit Menge", async () => {
    const rechnung = await invoice();
    const bearer = await entwurf("quelle").then(() => festschreiber());
    const ohneReferenz = await (await call("POST", "/lieferscheine", { invoiceId: rechnung.id })).json();
    const frei = await (
      await call("POST", "/lieferscheine", {
        contactId,
        lines: [{ description: "Leihgerät", quantity: 1_000, unit: "Stk." }],
        externalSource: "wawi",
        externalId: "leih-1",
      })
    ).json();
    const { note: leer } = await entwurf("leer", { lines: [] });
    for (const id of [ohneReferenz.id, frei.id, leer.id]) {
      expect((await festschreiben(id, bearer)).status).toBe(422);
    }
    expect(await finals()).toBe(0);
  });

  it("die Korrektur eines Lieferscheins bleibt in Haben", async () => {
    const { note } = await entwurf();
    const bearer = await festschreiber();
    expect((await festschreiben(note.id, bearer)).status).toBe(200);
    const korrektur = await rechnungen.correctDeliveryNote(actor, note.id, "2026-10-07");
    expect((await festschreiben(korrektur.id, bearer)).status).toBe(422);
    expect(await finals()).toBe(1);
  });

  it("schreibt zu einer stornierten Rechnung nichts fest; das geht nur in Haben", async () => {
    const { rechnung, note } = await entwurf();
    await rechnungen.cancelInvoice(actor, rechnung.id, "2026-10-06");
    const response = await festschreiben(note.id, await festschreiber());
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toMatch(/storniert/);
    expect(await finals()).toBe(0);
  });

  it("ein wiederholter Aufruf nach dem Storno der Rechnung liefert den festgeschriebenen Lieferschein", async () => {
    const { rechnung, note } = await entwurf();
    const bearer = await festschreiber();
    expect((await festschreiben(note.id, bearer)).status).toBe(200);
    await rechnungen.cancelInvoice(actor, rechnung.id, "2026-10-06");
    const wieder = await festschreiben(note.id, bearer);
    expect(wieder.status).toBe(200);
    expect(await wieder.json()).toMatchObject({ number: "LS-2026-001", festgeschrieben: false });
  });

  it("das Recht braucht eine Quelle; auch eine, aus der nur Lieferscheine kommen", async () => {
    const create = (finalizeSource?: string) =>
      mcp.createMcpToken({ name: "Wawi", days: 30, scopes: ["lieferscheine:festschreiben"], finalizeSource }, new Date(), actor);
    await expect(create()).rejects.toThrow(/Quelle wählen/);
    await expect(create("unbekannt")).rejects.toThrow(/noch keine Rechnungen oder Lieferscheine/);
    await entwurf();
    await create("wawi");
    const [row] = await sql`select finalize_source, finalize_unpaid from mcp_tokens where name = 'Wawi'`;
    expect(row).toEqual({ finalize_source: "wawi", finalize_unpaid: false });
    // Auch wenn der einzige Lieferschein der Quelle schon festgeschrieben ist, also kein Entwurf mehr
    const { note } = await entwurf("nur-final", { externalSource: "lager" });
    await rechnungen.finalizeDeliveryNote(actor, note.id);
    expect(await rechnungen.externalDocumentSources()).toEqual(["lager", "wawi"]);
  });

  it("OpenAPI beschreibt Endpunkt und Recht", async () => {
    const { paths } = await (await call("GET", "/openapi.json")).json();
    expect(paths["/lieferscheine/{id}/festschreiben"].post.security).toEqual([{ token: ["lieferscheine:festschreiben"] }]);
  });
});
