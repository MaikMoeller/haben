import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Nummernkreise von Rechnungen und Kundennummern über die REST-API lesen (#3689): eine Vorschau ohne Reservierung. Die
 * Buchung ändert sich nicht, daher ohne SKR und Ist/Soll. Erfundene Daten.
 */

const pdf = (marker: string) => new TextEncoder().encode(`%PDF-1.4\n% ${marker}\n%%EOF\n`);

describe.skipIf(!testDatabaseUrl)("REST-API Nummernkreise (Postgres, #3689)", () => {
  type Scope = import("../mcp/index.ts").TokenScope;
  type Json = Record<string, unknown> & { error?: { code: string; message: string; issues?: { path: string; message: string }[] } };
  let api: typeof import("./index.ts");
  let routes: typeof import("./routes.ts").API_ROUTES;
  let schemas: typeof import("./nummernkreise.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const unbekannt = "00000000-0000-4000-8000-000000000000";
  let lesen: string;
  let contactA: string;
  let contactB: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    routes = (await import("./routes.ts")).API_ROUTES;
    schemas = await import("./nummernkreise.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    rechnungen = await import("../rechnungen/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, inbox_outgoing, journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, versteuerung, kontenrahmen)
      values (1, 'Muster Technik GmbH', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'soll', 'SKR03')`;
    await mcp.setMcpEnabled(actor, true);
    contactA = await kontakt("10001", "Nordwerk Software GmbH");
    contactB = await kontakt("10002", "Südhang Design GbR");
    lesen = await token(["rechnungen:lesen", "kontakte:lesen"]);
  }, 30_000);

  const kontakt = async (kundennummer: string, name: string) =>
    (
      await stammdaten.createContact(actor, {
        kundennummer,
        name,
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;

  const token = async (scopes: Scope[]) => (await mcp.createMcpToken({ name: "Backoffice", days: 30, scopes }, new Date(), actor)).token;

  async function send(tokenValue: string | null, method: string, path: string, init: RequestInit = {}) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        ...init,
        method,
        headers: { ...init.headers, ...(tokenValue ? { Authorization: `Bearer ${tokenValue}` } : {}) },
      }),
    );
    const text = await response.text();
    return { status: response.status, json: (text ? JSON.parse(text) : null) as Json };
  }

  /** Der Rechnungskreis, genau wie beschrieben */
  async function kreis(query = "date=2027-03-01", tokenValue = lesen) {
    const { status, json } = await send(tokenValue, "GET", `/rechnungen/nummernkreis?${query}`);
    expect(json.error).toBeUndefined();
    expect(status).toBe(200);
    expect(schemas.invoiceNumberingSchema.strict().parse(json)).toEqual(json);
    return json;
  }

  async function kundennummern(tokenValue = lesen) {
    const { status, json } = await send(tokenValue, "GET", "/kontakte/nummernkreis");
    expect(json.error).toBeUndefined();
    expect(status).toBe(200);
    expect(schemas.customerNumberingSchema.strict().parse(json)).toEqual(json);
    return json;
  }

  const eigene = async (issueDate = "2027-03-01", contactId = contactA) => {
    const draft = await rechnungen.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    });
    return (await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).number;
  };

  const fremde = (number: string, issueDate = "2027-02-15") => ({
    number,
    issueDate,
    dueDate: issueDate,
    contactId: contactA,
    taxes: [{ rate: 1900 as const, net: 50_000, tax: 9_500 }],
  });

  const formate = (invoice: string, extra: { invoiceRunning?: boolean; invoiceMonthly?: boolean; invoicePerCustomer?: boolean } = {}) =>
    rechnungen.saveNumberFormats(actor, { invoice, quote: "AN-{JJJJ}-{NNN}", ...extra });

  /** Alles, was ein lesender Aufruf nicht ändern darf */
  const stand = async () => ({
    audit: (await sql`select count(*)::int as n from audit_log`)[0]!.n as number,
    zaehler: await sql`select year, contact_id, last from invoice_number_counters order by year, contact_id`.then((rows) => rows.map((r) => ({ ...r }))),
    firma: await sql`select customer_number_next, updated_at from company`.then((rows) => rows.map((r) => ({ ...r }))),
    rechnungen: (await sql`select count(*)::int as n from invoices`)[0]!.n as number,
    kontakte: (await sql`select count(*)::int as n from contacts`)[0]!.n as number,
  });

  /** Ruft den Handler ohne Anmeldung auf */
  const aufruf = (path: string, query: Record<string, string> = {}) =>
    routes
      .find((r) => r.method === "GET" && r.path === path)!
      .handler({
        actor,
        tokenName: "Backoffice",
        params: {},
        query,
        body: undefined,
        baseUrl: "",
        today: "2027-03-01",
        finalizeSource: null,
        finalizeUnpaid: false,
        tokenId: unbekannt,
        scopes: [],
      });

  describe("GET /rechnungen/nummernkreis", () => {
    it("zeigt den Kreis des Rechnungsdatums; zweimal abfragen verbraucht nichts, die nächste Rechnung bekommt genau next", async () => {
      await formate("RE-{JJJJ}-{NNNN}");
      expect(await kreis()).toEqual({
        date: "2027-03-01",
        format: "RE-{JJJJ}-{NNNN}",
        running: false,
        monthly: false,
        perCustomer: false,
        circle: 2027,
        last: 0,
        next: "RE-2027-0001",
        lastInvoice: null,
      });
      expect(await eigene("2027-02-10")).toBe("RE-2027-0001");

      const vorher = await stand();
      const erste = await kreis();
      expect(await kreis()).toEqual(erste);
      expect(await stand()).toEqual(vorher);
      expect(erste).toMatchObject({ last: 1, next: "RE-2027-0002", lastInvoice: { number: "RE-2027-0001", issueDate: "2027-02-10" } });

      expect(await eigene()).toBe(erste.next);
      expect(await kreis()).toMatchObject({ last: 2, next: "RE-2027-0003", lastInvoice: { number: "RE-2027-0002", issueDate: "2027-03-01" } });
      // Ein anderes Jahr ist ein anderer Kreis
      expect(await kreis("date=2028-01-01")).toMatchObject({ circle: 2028, last: 0, next: "RE-2028-0001", lastInvoice: null });
    });

    it("nimmt ohne date den heutigen Tag", async () => {
      const { today } = await import("../../today.ts");
      expect(await kreis("")).toMatchObject({ date: today(), running: false });
    });

    it("monatlicher Zähler: monthly und circle benennen den Monatskreis", async () => {
      await formate("RE-{JJ}-{MM}-{NNNN}", { invoiceMonthly: true });
      const antwort = await kreis("date=2027-03-01");
      expect(antwort).toMatchObject({ running: false, monthly: true, circle: 2027 * 12 + 3, next: "RE-27-03-0001" });
    });

    it("durchlaufender Zähler: ein Kreis 0 über den Jahreswechsel", async () => {
      await formate("RE-{NNNNN}", { invoiceRunning: true });
      expect(await eigene("2026-12-30")).toBe("RE-00001");
      const januar = await kreis("date=2027-01-02");
      expect(januar).toMatchObject({
        running: true,
        monthly: false,
        circle: 0,
        last: 1,
        next: "RE-00002",
        lastInvoice: { number: "RE-00001", issueDate: "2026-12-30" },
      });
      expect(await eigene("2027-01-02")).toBe(januar.next);
    });

    it("zeigt eine von Hand gesetzte nächste Nummer, ohne dass es dazu eine Rechnung gibt", async () => {
      await formate("RE-{JJJJ}-{NNNN}");
      await rechnungen.setNextNumber(actor, "2027-01-01", 42);
      const gesetzt = await kreis();
      expect(gesetzt).toMatchObject({ last: 41, next: "RE-2027-0042", lastInvoice: null });
      expect(await eigene()).toBe(gesetzt.next);
    });

    it("eine wartende Einlieferung zählt nicht, die übernommene hebt last und next, lastInvoice bleibt die eigene", async () => {
      await formate("RE-{JJJJ}-{NNNN}");
      await eigene("2027-02-10");
      const extern = await token(["rechnungen:extern"]);
      const vorher = await kreis();
      const form = new FormData();
      form.append("datei", new File([pdf("Projektrechnung")], "RE-2027-0042.pdf"));
      form.append("angaben", JSON.stringify(fremde("RE-2027-0042")));
      expect((await send(extern, "POST", "/rechnungen/extern", { body: form })).status).toBe(201);
      expect(await kreis("date=2027-03-01", extern)).toEqual(vorher);
      expect(vorher).toMatchObject({ last: 1, next: "RE-2027-0002" });

      await rechnungen.adoptForeignInvoice(actor, fremde("RE-2027-0042"), pdf("Projektrechnung"), kleinunternehmerStand);
      const danach = await kreis();
      expect(danach).toMatchObject({ last: 42, next: "RE-2027-0043", lastInvoice: { number: "RE-2027-0001", issueDate: "2027-02-10" } });
      expect(await eigene()).toBe(danach.next);
    });

    it("Zähler je Kunde: contactId liefert den Kreis des Kunden, ohne contactId bleibt {KUNDENNR} stehen", async () => {
      await formate("RE-{KUNDENNR}-{JJJJ}-{NNN}", { invoicePerCustomer: true });
      expect(await eigene("2027-02-10", contactA)).toBe("RE-10001-2027-001");
      // Die Schreibweise der ID zählt nicht, auch nicht für lastInvoice
      const a = await kreis(`date=2027-03-01&contactId=${contactA.toUpperCase()}`);
      expect(a).toMatchObject({
        perCustomer: true,
        circle: 2027,
        last: 1,
        next: "RE-10001-2027-002",
        lastInvoice: { number: "RE-10001-2027-001", issueDate: "2027-02-10" },
      });
      const b = await kreis(`date=2027-03-01&contactId=${contactB}`);
      expect(b).toMatchObject({ last: 0, next: "RE-10002-2027-001", lastInvoice: null });
      expect(await kreis()).toMatchObject({ perCustomer: true, last: 0, next: "RE-{KUNDENNR}-2027-001", lastInvoice: null });
      expect(await eigene("2027-03-01", contactA)).toBe(a.next);
      expect(await eigene("2027-03-01", contactB)).toBe(b.next);
    });

    it("Zähler je Kunde: Hat der Kontakt keine Kundennummer, bleibt {KUNDENNR} in next stehen", async () => {
      await formate("RE-{KUNDENNR}-{JJJJ}-{NNN}", { invoicePerCustomer: true });
      const ohneNummer = await kontakt("", "Ohne Kundennummer");
      expect(await kreis(`date=2027-03-01&contactId=${ohneNummer}`)).toMatchObject({ last: 0, next: "RE-{KUNDENNR}-2027-001" });
      await expect(eigene("2027-03-01", ohneNummer)).rejects.toThrow(/braucht eine Kundennummer/);
    });

    it("lehnt contactId mit 422 ab, wenn der Zähler je Kunde aus ist oder es den Kontakt nicht gibt", async () => {
      const aus = await send(lesen, "GET", `/rechnungen/nummernkreis?contactId=${contactA}`);
      expect(aus.status).toBe(422);
      expect(aus.json.error).toMatchObject({ code: "unprocessable", message: expect.stringContaining("nicht eingeschaltet") });
      await formate("RE-{KUNDENNR}-{JJJJ}-{NNN}", { invoicePerCustomer: true });
      const fremd = await send(lesen, "GET", `/rechnungen/nummernkreis?contactId=${unbekannt}`);
      expect(fremd.status).toBe(422);
      expect(fremd.json.error).toMatchObject({ code: "unprocessable", message: expect.stringContaining("Kontakt nicht gefunden") });
    });

    it.each(["2000-01-01", "2100-12-31"])("nimmt den ersten und den letzten erlaubten Tag an: %s", async (date) => {
      expect(await kreis(`date=${date}`)).toMatchObject({ date, circle: Number(date.slice(0, 4)), last: 0 });
    });

    it("lastInvoice liegt nie über last, auch wenn während der Abfrage eine Rechnung festgeschrieben wird", async () => {
      await formate("RE-{JJJJ}-{NNNN}");
      await eigene("2027-02-10");
      const { db } = await import("../../db/index.ts");
      const transaction = db.transaction.bind(db);
      // Direkt nachdem der Zähler gelesen ist, schreibt jemand anders die nächste Rechnung fest
      const spy = vi.spyOn(db, "transaction").mockImplementationOnce(async (...args) => {
        const gelesen = await transaction(...args);
        expect(await eigene()).toBe("RE-2027-0002");
        return gelesen;
      });
      try {
        const antwort = await aufruf("/rechnungen/nummernkreis", { date: "2027-03-01" });
        expect(antwort).toMatchObject({ status: 200, body: { last: 1, lastInvoice: { number: "RE-2027-0001" } } });
      } finally {
        spy.mockRestore();
      }
      expect(await kreis()).toMatchObject({ last: 2, lastInvoice: { number: "RE-2027-0002" } });
    });

    it.each([
      ["ein deutsches Datum", "date=01.03.2027", "date"],
      ["einen Tag, den es nicht gibt", "date=2027-02-30", "date"],
      ["ein leeres Datum", "date=", "date"],
      ["das Jahr 1", "date=0001-01-01", "date"],
      ["ein Jahr vor 2000", "date=1999-12-31", "date"],
      ["ein Jahr nach 2100", "date=2101-01-01", "date"],
      ["ein überlanges Datum", `date=2027-03-01${"0".repeat(5000)}`, "date"],
      ["eine Kundennummer statt der ID", "contactId=10001", "contactId"],
      ["eine leere contactId", "contactId=", "contactId"],
      ["eine überlange contactId", `contactId=${"a".repeat(5000)}`, "contactId"],
      ["SQL in contactId", "contactId=%27%20or%201%3D1", "contactId"],
      ["einen unbekannten Parameter", "kind=angebot", ""],
    ])("lehnt %s mit 400 ab", async (_, query, feld) => {
      const { status, json } = await send(lesen, "GET", `/rechnungen/nummernkreis?${query}`);
      expect(status).toBe(400);
      expect(json.error).toMatchObject({ code: "validation_failed", issues: [{ path: feld }] });
    });
  });

  describe("GET /kontakte/nummernkreis", () => {
    it("ohne Format vergibt Haben nichts: preview und highest sind null", async () => {
      expect(await kundennummern()).toEqual({ format: "", next: 1, preview: null, highest: null });
    });

    it("POST /kontakte ohne kundennummer bekommt danach genau preview; zweimal abfragen verbraucht nichts", async () => {
      await stammdaten.saveCustomerNumbering(actor, { format: "K-{NNNN}", next: 1 });
      await kontakt("K-0001", "Von Hand vergeben");
      const vorher = await stand();
      const erste = await kundennummern();
      expect(await kundennummern()).toEqual(erste);
      expect(await stand()).toEqual(vorher);
      // Der Zähler steht noch auf 1, die vergebene K-0001 überspringt Haben
      expect(erste).toEqual({ format: "K-{NNNN}", next: 1, preview: "K-0002", highest: "K-0001" });

      const schreiben = await token(["kontakte:schreiben"]);
      const angelegt = await send(schreiben, "POST", "/kontakte", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Erika Beispiel" }),
      });
      expect(angelegt.status).toBe(201);
      expect(angelegt.json.kundennummer).toBe(erste.preview);
      expect(await kundennummern(schreiben)).toEqual({ format: "K-{NNNN}", next: 3, preview: "K-0003", highest: "K-0002" });
    });

    it("highest zählt von Hand vergebene und archivierte Nummern nach der laufenden Nummer, andere Formen nicht", async () => {
      await stammdaten.saveCustomerNumbering(actor, { format: "K-{NNN}", next: 1 });
      expect(await kundennummern()).toMatchObject({ highest: null });
      await kontakt("K-999", "Alphabetisch der letzte");
      const archiviert = await kontakt("K-1000", "Archiviert");
      await stammdaten.setContactArchived(actor, archiviert, true);
      for (const fremd of ["K-02000", "KD-5000", "K-3000a", "77000", "k-4000"]) await kontakt(fremd, `Andere Form ${fremd}`);
      expect(await kundennummern()).toEqual({ format: "K-{NNN}", next: 1, preview: "K-001", highest: "K-1000" });
    });

    it("preview überspringt auch die Nummer eines archivierten Kontakts, wie das Anlegen", async () => {
      await stammdaten.saveCustomerNumbering(actor, { format: "K-{NNN}", next: 7 });
      await stammdaten.setContactArchived(actor, await kontakt("K-007", "Archiviert"), true);
      expect(await kundennummern()).toEqual({ format: "K-{NNN}", next: 7, preview: "K-008", highest: "K-007" });
      const neu = await kontakt("", "Neu");
      expect((await stammdaten.getContact(neu))!.contact.kundennummer).toBe("K-008");
    });

    it("bei gleicher laufender Nummer aus zwei Jahren nennt highest die jüngere", async () => {
      await stammdaten.saveCustomerNumbering(actor, { format: "{JJJJ}-{NNN}", next: 1 });
      await kontakt("2026-017", "Kunde aus 2026");
      await kontakt("2024-017", "Kunde aus 2024");
      expect(await kundennummern()).toMatchObject({ highest: "2026-017" });
    });

    it("mit Jahr im Format gewinnt die laufende Nummer, nicht das Jahr", async () => {
      await stammdaten.saveCustomerNumbering(actor, { format: "{JJJJ}-{NNN}", next: 1 });
      await kontakt("2024-017", "Kunde aus 2024");
      await kontakt("2026-003", "Kunde aus 2026");
      expect(await kundennummern()).toMatchObject({ highest: "2024-017" });
    });

    it("nimmt keine Parameter", async () => {
      expect((await send(lesen, "GET", "/kontakte/nummernkreis?date=2027-01-01")).status).toBe(400);
    });
  });

  describe("Rechte", () => {
    it("ohne Token 401, ohne passendes Recht 403 mit dem Namen der Rechte", async () => {
      for (const path of ["/rechnungen/nummernkreis", "/kontakte/nummernkreis"]) expect((await send(null, "GET", path)).status).toBe(401);
      const kontakte = await token(["kontakte:lesen", "angebote:lesen", "rechnungen:vorlagen-anlegen", "haben:lesen"]);
      const verboten = await send(kontakte, "GET", "/rechnungen/nummernkreis");
      expect(verboten.status).toBe(403);
      expect(verboten.json.error!.message).toContain("„rechnungen:lesen“ oder „rechnungen:extern“");
      const nurRechnungen = await token(["rechnungen:lesen", "rechnungen:extern", "adressbuch:lesen"]);
      const ohneKontakte = await send(nurRechnungen, "GET", "/kontakte/nummernkreis");
      expect(ohneKontakte.status).toBe(403);
      expect(ohneKontakte.json.error!.message).toContain("„kontakte:lesen“");
    });

    it("rechnungen:entwuerfe schließt den Rechnungskreis mit rechnungen:lesen ein", async () => {
      expect(await kreis("date=2027-03-01", await token(["rechnungen:entwuerfe"]))).toMatchObject({ circle: 2027 });
    });

    it("rechnungen:extern bekommt von allen Endpunkten nur den Rechnungskreis dazu", async () => {
      const extern = await token(["rechnungen:extern"]);
      const erlaubt: string[] = [];
      for (const route of routes) {
        const { status } = await send(extern, route.method, route.path.replace(/\{\w+\}/g, unbekannt));
        if (status !== 403) erlaubt.push(`${route.method} ${route.path}`);
      }
      expect(erlaubt.sort()).toEqual(["GET /rechnungen/extern/{id}", "GET /rechnungen/nummernkreis", "POST /rechnungen/extern"]);
    });
  });

  it("legt ohne Firmenzeile keine an: beide Endpunkte zeigen die Vorgaben", async () => {
    // Über HTTP kommt das nicht vor, weil schon die Anmeldung die Firmendaten liest; deshalb direkt am Handler
    await leeren(sql)`truncate company cascade`;
    const vorher = await stand();
    expect(await aufruf("/rechnungen/nummernkreis")).toMatchObject({ status: 200, body: { format: "{JJJJ}-{NNN}", next: "2027-001", lastInvoice: null } });
    expect(await aufruf("/kontakte/nummernkreis")).toMatchObject({ status: 200, body: { format: "", next: 1, preview: null, highest: null } });
    expect(await stand()).toEqual(vorher);
    expect(vorher.firma).toEqual([]);
  });
});
