import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/* Abschlags- und Schlussrechnung als Entwurf über die REST-API (#3873): dieselben Regeln und Abzüge wie im Editor */

describe.skipIf(!testDatabaseUrl)("REST-API: Abschlags- und Schlussrechnung (Postgres, #3873)", () => {
  type Scope = import("../mcp/index.ts").TokenScope;
  let api: typeof import("./index.ts");
  let schemas: typeof import("./schemas.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let sql: postgres.Sql;
  let contactId: string;
  let t: string;
  const actor = "test-user";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  const line = (unitPrice: number, taxRate: 1900 | 700 | 0 = 1900, quantity = 1000) => ({
    description: "Beratung",
    quantity,
    unit: "Std.",
    unitPrice,
    taxRate,
  });
  /** 3.000,00 € zu 19 % und 3 × 49,90 € zu 7 % */
  const LINES = [line(300_000), line(4_990, 700, 3000)];
  /** Der Abschlag: 1.000,00 € zu 19 % und 50,00 € zu 7 %, netto */
  const ABSCHLAG = [line(100_000), line(5_000, 700)];
  const draft = (extra: Record<string, unknown> = {}) => ({ contactId, issueDate: today, lines: LINES, ...extra });

  async function token(scopes: Scope[], extra: Record<string, unknown> = {}) {
    await mcp.setMcpEnabled(actor, true);
    return (await mcp.createMcpToken({ name: "Auftragsverwaltung", days: 30, scopes, ...extra }, new Date(), actor)).token;
  }

  async function call(method: string, path: string, body?: unknown, tokenValue = t) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${tokenValue}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: await response.json() };
  }

  async function created(extra: Record<string, unknown> = {}) {
    const response = await call("POST", "/rechnungen", draft(extra));
    expect(response.status, JSON.stringify(response.json)).toBe(201);
    return schemas.invoiceSchema.parse(response.json);
  }

  const finalize = (id: string) => rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);

  /** Über die API angelegt, in Haben festgeschrieben */
  const abschlag = async (extra: Record<string, unknown> = {}) => finalize((await created({ variant: "abschlag", lines: ABSCHLAG, ...extra })).id);

  const taxes = async (id: string) =>
    (await sql`select rate, base, tax from invoice_taxes where invoice_id = ${id} order by rate desc`).map((r) => [r.rate, r.base, r.tax]);
  const count = async () => (await sql`select count(*)::int as n from invoices`)[0]!.n as number;

  const kunde = async (name: string) =>
    (await call("POST", "/kontakte", { name, strasse: "Hafenweg 3", plz: "20457", ort: "Hamburg", email: "b@beispiel.example" })).json.id as string;

  /** 422 allein am Feld, die Meldung passt */
  const abgelehnt = (response: Awaited<ReturnType<typeof call>>, message: RegExp, path = "deducts") => {
    expect(response.status, JSON.stringify(response.json)).toBe(422);
    expect(response.json.error.code).toBe("unprocessable");
    expect(response.json.error.issues).toEqual([{ path, message: expect.stringMatching(message) }]);
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    schemas = await import("./schemas.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    rechnungen = await import("../rechnungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, quote_lines, quotes, quote_number_counters, invoice_lines, invoice_taxes,
      invoices, invoice_number_counters, contact_versions, contacts, articles, units, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    t = await token(["rechnungen:entwuerfe", "kontakte:schreiben"]);
    contactId = await kunde("Beispiel GmbH");
  });

  it("legt einen Abschlag als Anzahlung vor Leistung an und zieht ihn in der Schlussrechnung ab", async () => {
    const erste = await created({ variant: "abschlag", lines: [line(150_000)] });
    expect(erste).toMatchObject({ status: "draft", variant: "abschlag", deducts: [], net: 150_000, tax: 28_500 });
    expect((await rechnungen.getInvoice(erste.id))!.invoice.advanceType).toBe("anzahlung");
    await finalize(erste.id);

    const schluss = await created({ variant: "schluss", deducts: [erste.id], lines: [line(300_000)] });
    expect(schluss).toMatchObject({ status: "draft", variant: "schluss", deducts: [erste.id], net: 150_000, tax: 28_500, gross: 178_500 });
    expect(schluss.lines.map((l) => [l.net, l.deductionOf])).toEqual([
      [300_000, null],
      [-150_000, erste.id],
    ]);
    expect((await call("GET", `/rechnungen/${schluss.id}`)).json).toEqual(schluss);
    expect(await finalize(schluss.id)).toMatchObject({ status: "final", net: 150_000 });
  }, 30_000);

  it("zieht nach einer Korrektur nur den verbliebenen Betrag ab, und nichts mehr, wenn keiner bleibt (#3861)", async () => {
    // Bezahlt: Sonst verlangt Haben für die volle Minderung ein Storno
    const { id, number } = await abschlag({ paymentMethod: "bereits_bezahlt", paidVia: "eBay", paidOn: today });
    const berichtige = async (minderung: ReturnType<typeof line>) => {
      const input = rechnungen.draftSchema.parse({ ...(await rechnungen.newDraftDefaults(today)), ...draft({ lines: [minderung] }) });
      await finalize((await rechnungen.createDraft(actor, input, { kind: "korrektur", correctsId: id })).id);
    };
    // 3.149,70 − (1.000,00 + 50,00 − 25,00)
    await berichtige(line(-2_500, 700));
    const schluss = await created({ variant: "schluss", deducts: [id] });
    expect(schluss.lines.filter((l) => l.deductionOf).map((l) => [l.taxRate, l.net])).toEqual([
      [1900, -100_000],
      [700, -2_500],
    ]);
    expect(schluss.net).toBe(212_470);

    // PATCH rechnet den Abzug eines Entwurfs von vor der Korrektur neu
    await berichtige(line(-100_000));
    const url = `/rechnungen/${schluss.id}`;
    expect((await call("PATCH", url, { note: "Danke" })).json).toMatchObject({ deducts: [id], net: 312_470 });
    await berichtige(line(-2_500, 700));
    abgelehnt(await call("PATCH", url, { note: "Neu" }), new RegExp(`${number} ist vollständig berichtigt`));
    // Eine ganz berichtigte ist nicht mehr offen, deducts darf fehlen
    expect(await created({ variant: "schluss" })).toMatchObject({ deducts: [], net: 314_970 });
  }, 30_000);

  describe("Schlussrechnung mit zwei Steuersätzen und Gesamtrabatt, von Hand gerechnet", () => {
    it.each([
      // 2.850,00 − 1.000,00 und 142,21 − 50,00
      [
        "5 %, netto",
        { kind: "prozent", value: 500 },
        "netto",
        [
          [1900, 185_000, 35_150],
          [700, 9_221, 645],
        ],
        { net: 194_221, tax: 35_795, gross: 230_016 },
      ],
      // 2.904,74 − 1.000,00 und 144,95 − 50,00
      [
        "100,01 €, netto",
        { kind: "betrag", value: 10_001 },
        "netto",
        [
          [1900, 190_474, 36_190],
          [700, 9_495, 665],
        ],
        { net: 199_969, tax: 36_855, gross: 236_824 },
      ],
      // Brutto 2.850,00 − 1.190,00 und 142,21 − 53,50
      [
        "5 %, brutto",
        { kind: "prozent", value: 500 },
        "brutto",
        [
          [1900, 139_496, 26_504],
          [700, 8_291, 580],
        ],
        { net: 147_787, tax: 27_084, gross: 174_871 },
      ],
    ])("%s", async (_, discount, priceMode, stored, sums) => {
      const { id } = await abschlag();
      const schluss = await created({ variant: "schluss", deducts: [id], discount, priceMode });
      expect(schluss).toMatchObject({ ...sums, discount });
      expect(await taxes(schluss.id)).toEqual(stored);
    });
  });

  it.each([
    ["netto", { kind: "prozent", value: 750 }],
    ["brutto", { kind: "betrag", value: 10_001 }],
  ])(
    "gleicht dem Entwurf aus dem Editor, auch festgeschrieben: %s",
    async (priceMode, discount) => {
      const gespeichert = async (id: string) => {
        const [{ id: _id, created_at: _created, updated_at: _updated, ...invoice }] = (await sql`select * from invoices where id = ${id}`) as [postgres.Row];
        const lines = await sql`select * from invoice_lines where invoice_id = ${id} order by position`;
        return { invoice, lines: lines.map(({ id: _line, invoice_id: _invoice, ...rest }) => rest), taxes: await taxes(id) };
      };
      const xml = async (id: string) => {
        const final = await finalize(id);
        return final.xml!.replaceAll(final.number!, "NUMMER");
      };
      const imEditor = async (extra: Record<string, unknown>) =>
        rechnungen.createDraft(actor, rechnungen.draftSchema.parse({ ...(await rechnungen.newDraftDefaults(today)), ...draft(extra) }));

      const angaben = { variant: "abschlag", lines: ABSCHLAG, priceMode, discount, format: "xrechnung-ubl" };
      const [ersterApi, ersterEditor] = [await created(angaben), await imEditor(angaben)];
      expect(await gespeichert(ersterApi.id)).toEqual(await gespeichert(ersterEditor.id));
      expect(await xml(ersterApi.id)).toBe(await xml(ersterEditor.id));

      // Der Editor nennt die Abschläge nach Datum und Nummer, das Programm hier umgekehrt
      const schluss = { variant: "schluss", priceMode, discount, format: "xrechnung-ubl" };
      const ueberApi = await created({ ...schluss, deducts: [ersterEditor.id, ersterApi.id] });
      const ausEditor = await imEditor({ ...schluss, deducts: [ersterApi.id, ersterEditor.id] });
      expect(ueberApi.deducts).toEqual([ersterApi.id, ersterEditor.id]);
      expect(await gespeichert(ueberApi.id)).toEqual(await gespeichert(ausEditor.id));
      const xmlApi = await xml(ueberApi.id);
      expect(xmlApi).toContain("AllowanceTotalAmount");
      // Erst das Storno gibt die Abschläge für die zweite Schlussrechnung frei
      await rechnungen.cancelInvoice(actor, ueberApi.id, today);
      expect(xmlApi).toBe(await xml(ausEditor.id));
    },
    60_000,
  );

  describe("Regeln für deducts: 422 am Feld, beim Anlegen und beim Ändern", () => {
    /** Beim Anlegen entsteht nichts, beim Ändern bleibt der Entwurf, wie er ist */
    async function beideWege(message: RegExp, extra: Record<string, unknown>) {
      const vorher = await count();
      abgelehnt(await call("POST", "/rechnungen", draft({ variant: "schluss", ...extra })), message);
      expect(await count()).toBe(vorher);
      const entwurf = await created();
      abgelehnt(await call("PATCH", `/rechnungen/${entwurf.id}`, { note: "Neu", variant: "schluss", ...extra }), message);
      expect((await call("GET", `/rechnungen/${entwurf.id}`)).json).toEqual(entwurf);
    }

    it("noch Entwurf", async () => {
      const { id } = await created({ variant: "abschlag", lines: ABSCHLAG });
      await beideWege(/nicht festgeschrieben oder storniert/, { deducts: [id] });
    });

    it("storniert", async () => {
      const { id } = await abschlag();
      await rechnungen.cancelInvoice(actor, id, today);
      await beideWege(/nicht festgeschrieben oder storniert/, { deducts: [id] });
    });

    it("unbekannt oder eine normale Rechnung", async () => {
      await beideWege(/nicht festgeschrieben oder storniert/, { deducts: ["00000000-0000-4000-8000-000000000000"] });
      const { id } = await finalize((await created()).id);
      await beideWege(/nicht festgeschrieben oder storniert/, { deducts: [id] });
    }, 30_000);

    it("von einem anderen Kunden", async () => {
      const { id } = await abschlag({ contactId: await kunde("Andere GmbH") });
      await beideWege(/gehört zu einem anderen Kunden/, { deducts: [id] });
    });

    it("mit anderer Umsatzsteuer-Behandlung oder Währung", async () => {
      const { id } = await abschlag();
      await beideWege(/andere Umsatzsteuer-Behandlung/, { deducts: [id], taxTreatment: "ausfuhr", lines: [line(300_000, 0)] });
      await beideWege(/andere[rn]? Währung/, { deducts: [id], currency: "CHF", exchangeRate: "0,95" });
    });

    it("schon in einer anderen Schlussrechnung abgezogen", async () => {
      const { id } = await abschlag();
      const { number } = await finalize((await created({ variant: "schluss", deducts: [id] })).id);
      await beideWege(new RegExp(`schon in Schlussrechnung ${number} abgezogen`), { deducts: [id] });
    }, 30_000);

    it("zusammen mehr als die Gesamtleistung; genau so viel geht", async () => {
      const [a, b] = [await abschlag({ lines: [line(60_000)] }), await abschlag({ lines: [line(40_000)] })];
      await beideWege(/Abschläge übersteigen die Gesamtleistung/, { deducts: [a.id, b.id], lines: [line(99_999)] });
      expect(await created({ variant: "schluss", deducts: [a.id, b.id], lines: [line(100_000)] })).toMatchObject({ net: 0, tax: 0, gross: 0 });
      // Ohne Abzug liegt eine negative Summe nicht an den Abschlägen; den Entwurf nimmt die API an wie jeden anderen
      expect(await created({ variant: "schluss", deducts: [], lines: [line(-100)] })).toMatchObject({ net: -100 });
    }, 30_000);

    it("zusammen mehr als die Gesamtleistung, auch mit externer Referenz und in Fremdwährung ohne Kurs", async () => {
      const { id } = await abschlag({ lines: [line(60_000)] });
      await beideWege(/Abschläge übersteigen/, { deducts: [id], lines: [line(59_999)] });
      const referenz = { externalSource: "auftrag", externalId: "A-18-schluss" };
      abgelehnt(await call("POST", "/rechnungen", draft({ variant: "schluss", deducts: [id], lines: [line(59_999)], ...referenz })), /Abschläge übersteigen/);

      // Ohne Kurs stehen am Entwurf 0 Euro; verglichen wird in der Währung der Rechnung
      const schweiz = (await call("POST", "/kontakte", { name: "Alpen AG", strasse: "Seeweg 1", plz: "8001", ort: "Zürich", land: "CH" })).json.id;
      const chf = { contactId: schweiz, currency: "CHF", taxTreatment: "drittland", serviceFrom: today, lines: [line(60_000, 0)] };
      const franken = await abschlag({ ...chf, exchangeRate: "0,95" });
      await beideWege(/Abschläge übersteigen/, { ...chf, deducts: [franken.id], lines: [line(59_999, 0)] });
      expect(await created({ ...chf, variant: "schluss", deducts: [franken.id] })).toMatchObject({ deducts: [franken.id] });
    }, 30_000);

    it("ohne Schlussrechnung", async () => {
      const { id } = await abschlag();
      const normale = `/rechnungen/${(await created()).id}`;
      const schluss = `/rechnungen/${(await created({ variant: "schluss", deducts: [id] })).id}`;
      for (const variant of [undefined, null, "abschlag"]) {
        abgelehnt(await call("POST", "/rechnungen", draft({ variant, deducts: [id] })), /nur bei einer Schlussrechnung/);
        abgelehnt(await call("PATCH", normale, { variant, deducts: [id] }), /nur bei einer Schlussrechnung/);
        if (variant !== undefined) abgelehnt(await call("PATCH", schluss, { variant, deducts: [id] }), /nur bei einer Schlussrechnung/);
      }
      expect(await created({ deducts: [] })).toMatchObject({ variant: null, deducts: [] });
    });

    it("fehlt es, nennt die Meldung alle offenen Abschläge des Kunden mit Nummer und ID", async () => {
      const taxDetails = { exemption: { number: "21", letter: null }, ancillary: null, foreignPlace: null, assetDisposal: false };
      const [a, b] = [await abschlag(), await abschlag({ taxTreatment: "steuerfrei", taxDetails, lines: [line(1_000, 0)] })];
      const fremd = await abschlag({ contactId: await kunde("Andere GmbH") });
      const vorher = await count();
      const response = await call("POST", "/rechnungen", draft({ variant: "schluss" }));
      abgelehnt(response, /offene Abschlagsrechnungen/);
      for (const text of [a.id, a.number!, b.id, b.number!]) expect(response.json.error.message).toContain(text);
      expect(response.json.error.message).not.toContain(fremd.id);
      expect(await count()).toBe(vorher);

      // Ausdrücklich keinen abziehen; ohne offene Abschläge und ohne Kunden braucht es die Angabe nicht
      expect(await created({ variant: "schluss", deducts: [] })).toMatchObject({ variant: "schluss", deducts: [], net: 314_970 });
      expect(await created({ variant: "schluss", contactId: await kunde("Dritte GmbH") })).toMatchObject({ deducts: [] });
      expect(await created({ variant: "schluss", contactId: null })).toMatchObject({ deducts: [] });
    }, 30_000);
  });

  describe("Ändern", () => {
    it("ohne deducts bleiben die Abzüge genau einmal, auch mit neuen Positionen", async () => {
      const { id } = await abschlag();
      const url = `/rechnungen/${(await created({ variant: "schluss", deducts: [id] })).id}`;
      expect((await call("PATCH", url, { note: "Danke" })).json).toMatchObject({ note: "Danke", deducts: [id], net: 209_970 });
      const neu = await call("PATCH", url, { lines: [line(200_000), line(10_000, 700)] });
      expect(neu.json).toMatchObject({ deducts: [id], net: 105_000 });
      expect(neu.json.lines).toHaveLength(4);
      abgelehnt(await call("PATCH", url, { lines: [line(100)] }), /Abschläge übersteigen/);
      expect((await call("GET", url)).json).toEqual(neu.json);
    });

    it("macht aus einer normalen Rechnung eine Schlussrechnung und zurück", async () => {
      const { id } = await abschlag();
      const url = `/rechnungen/${(await created()).id}`;
      abgelehnt(await call("PATCH", url, { variant: "schluss" }), /offene Abschlagsrechnungen/);
      expect((await call("PATCH", url, { variant: "schluss", deducts: [id] })).json).toMatchObject({ variant: "schluss", deducts: [id], net: 209_970 });
      const zurueck = (await call("PATCH", url, { variant: null })).json;
      expect(zurueck).toMatchObject({ variant: null, deducts: [], net: 314_970 });
      expect(zurueck.lines).toHaveLength(2);
      expect((await call("PATCH", url, { variant: "abschlag" })).json).toMatchObject({ variant: "abschlag", deducts: [] });
    });

    it("ein anderer Kunde passt nicht zu den Abzügen; ohne Abzüge zählen seine offenen Abschläge", async () => {
      const { id } = await abschlag();
      const andere = await kunde("Andere GmbH");
      const mitAbzug = `/rechnungen/${(await created({ variant: "schluss", deducts: [id] })).id}`;
      abgelehnt(await call("PATCH", mitAbzug, { contactId: andere }), /gehört zu einem anderen Kunden/);

      const ohneKunde = `/rechnungen/${(await created({ variant: "schluss", contactId: null })).id}`;
      abgelehnt(await call("PATCH", ohneKunde, { contactId }), /offene Abschlagsrechnungen/);
      expect((await call("PATCH", ohneKunde, { contactId, deducts: [id] })).json).toMatchObject({ contactId, deducts: [id] });
    });

    it("die Entscheidung für keinen Abzug gilt weiter, wenn sich nur anderes ändert", async () => {
      await abschlag();
      const url = `/rechnungen/${(await created()).id}`;
      expect((await call("PATCH", url, { variant: "schluss", deducts: [] })).json).toMatchObject({ variant: "schluss", deducts: [] });
      expect((await call("PATCH", url, { note: "Danke" })).json).toMatchObject({ note: "Danke", variant: "schluss", deducts: [] });
      expect((await call("PATCH", url, { variant: "schluss", contactId: contactId.toUpperCase() })).status).toBe(200);
    });

    it("eine in Haben gewählte Teilleistung bleibt eine", async () => {
      const entwurf = await rechnungen.createDraft(
        actor,
        rechnungen.draftSchema.parse({ ...(await rechnungen.newDraftDefaults(today)), ...draft({ variant: "abschlag", advanceType: "teilleistung" }) }),
      );
      expect((await call("PATCH", `/rechnungen/${entwurf.id}`, { variant: "abschlag", note: "Danke" })).json).toMatchObject({ variant: "abschlag" });
      expect((await rechnungen.getInvoice(entwurf.id))!.invoice.advanceType).toBe("teilleistung");
    });

    it("Entwürfe zu einem Angebot bleiben in Haben", async () => {
      const { id } = await created({ variant: "abschlag" });
      const angebot = await rechnungen.createQuoteDraft(actor, {
        contactId,
        issueDate: today,
        validUntil: today,
        serviceFrom: null,
        serviceTo: null,
        note: "",
        lines: LINES as never,
      });
      await sql`update invoices set quote_id = ${angebot.id} where id = ${id}`;
      const response = await call("PATCH", `/rechnungen/${id}`, { note: "Danke" });
      expect(response.status).toBe(409);
      expect(response.json.error.message).toMatch(/zu einem Angebot/);
    });

    it("ein Rechnungsaustausch ist keine Schlussrechnung", async () => {
      const { id } = await finalize((await created()).id);
      await rechnungen.cancelInvoice(actor, id, today);
      const response = await call("POST", "/rechnungen", draft({ variant: "abschlag", replacesInvoiceId: id }));
      expect(response.status).toBe(422);
      expect(response.json.error.message).toMatch(/Nur eine normale Rechnung/);
    });
  });

  it("lehnt gelesene und zurückgeschickte Abzugszeilen ab, statt doppelt abzuziehen", async () => {
    const { id } = await abschlag({ lines: [line(150_000)] });
    const schluss = await created({ variant: "schluss", deducts: [id], lines: [line(300_000)] });
    // Unverändert nimmt schon das Schema sie nicht an, position, net und deductionOf sind keine Eingabe
    expect((await call("PATCH", `/rechnungen/${schluss.id}`, { lines: schluss.lines })).status).toBe(400);
    const zurueck = schluss.lines.map(({ position: _position, net: _net, deductionOf: _deduction, ...rest }) => rest);
    for (const extra of [{}, { language: "en" }, { priceMode: "brutto" }, { variant: null }, { deducts: [] }]) {
      abgelehnt(await call("PATCH", `/rechnungen/${schluss.id}`, { ...extra, lines: zurueck }), /Position 2 ist der Abzug/, "lines.1");
    }
    const vorher = await count();
    abgelehnt(await call("POST", "/rechnungen", draft({ variant: "schluss", deducts: [id], lines: zurueck })), /Position 2 ist der Abzug/, "lines.1");
    expect(await count()).toBe(vorher);
    // Auch, wenn die Zeilen aus einer Antwort in der anderen Sprache stammen
    const englisch = (await call("PATCH", `/rechnungen/${schluss.id}`, { language: "en" })).json;
    abgelehnt(await call("PATCH", `/rechnungen/${schluss.id}`, { lines: zurueck }), /Position 2 ist der Abzug/, "lines.1");
    expect((await call("GET", `/rechnungen/${schluss.id}`)).json).toEqual(englisch);
    await call("PATCH", `/rechnungen/${schluss.id}`, { language: "de" });
    expect((await call("GET", `/rechnungen/${schluss.id}`)).json).toEqual({ ...schluss, updatedAt: expect.any(String) });
    // Ein eigener Nachlass in derselben Höhe ist kein Abzug
    const nachlass = { ...line(-150_000), description: "Nachlass" };
    expect((await call("PATCH", `/rechnungen/${schluss.id}`, { lines: [line(500_000), nachlass] })).json).toMatchObject({ net: 200_000 });
    // Ohne die Zeilen mit deductionOf geht es
    const eigene = zurueck.filter((_, i) => schluss.lines[i]!.deductionOf === null);
    expect((await call("PATCH", `/rechnungen/${schluss.id}`, { lines: eigene })).json).toMatchObject({ net: 150_000 });
  });

  it("nimmt IDs in Großbuchstaben und doppelte IDs", async () => {
    const { id } = await abschlag();
    const gross = { contactId: contactId.toUpperCase(), variant: "schluss" };
    abgelehnt(await call("POST", "/rechnungen", draft(gross)), /offene Abschlagsrechnungen/);
    const schluss = await created({ ...gross, deducts: [id.toUpperCase(), id] });
    expect(schluss).toMatchObject({ contactId, deducts: [id], net: 209_970 });
    const geaendert = await call("PATCH", `/rechnungen/${schluss.id}`, { ...gross, deducts: [id.toUpperCase()] });
    expect(geaendert.json).toMatchObject({ contactId, deducts: [id], net: 209_970 });
  });

  it("dieselbe externe Referenz liefert die Schlussrechnung auch, wenn ihre Abschläge schon abgezogen sind", async () => {
    const { id } = await abschlag();
    const auftrag = { externalSource: "auftrag", externalId: "A-17-schluss", variant: "schluss", deducts: [id] };
    const schluss = await created(auftrag);
    await finalize(schluss.id);
    const { deducts: _deducts, ...ohneAngabe } = auftrag;
    await abschlag();
    for (const body of [auftrag, ohneAngabe]) {
      const response = await call("POST", "/rechnungen", draft(body));
      expect(response.status, JSON.stringify(response.json)).toBe(200);
      expect(response.json).toMatchObject({ id: schluss.id, status: "final", deducts: [id] });
    }
  }, 30_000);

  it("gleichzeitige Aufrufe mit denselben Abschlägen warten aufeinander, ohne sich zu blockieren", async () => {
    const status: number[] = [];
    for (let runde = 0; runde < 4; runde++) {
      const klein = { lines: [line(10_000)] };
      const [a, b, c] = [(await abschlag(klein)).id, (await abschlag(klein)).id, (await abschlag(klein)).id];
      const [erste, zweite] = [await created({ variant: "schluss", deducts: [a, b, c] }), await created({ variant: "schluss", deducts: [b] })];
      const antworten = await Promise.all([
        call("POST", "/rechnungen", draft({ variant: "schluss", deducts: [c, b] })),
        call("POST", "/rechnungen", draft({ variant: "schluss", deducts: [a, c] })),
        call("PATCH", `/rechnungen/${erste.id}`, { deducts: [b, a] }),
        call("PATCH", `/rechnungen/${zweite.id}`, { deducts: [c, b, a] }),
        call("PATCH", `/rechnungen/${erste.id}`, { note: "Danke" }),
      ]);
      status.push(...antworten.map((antwort) => antwort.status));
    }
    expect(status.filter((s) => s >= 400)).toEqual([]);
  }, 60_000);

  it("nennt am Storno einer Schlussrechnung keine Abzüge, aber die Zeile dazu", async () => {
    const { id } = await abschlag({ lines: [line(150_000)] });
    const schluss = await finalize((await created({ variant: "schluss", deducts: [id], lines: [line(300_000)] })).id);
    const storno = await rechnungen.cancelInvoice(actor, schluss.id, today);
    const gelesen = schemas.invoiceSchema.parse((await call("GET", `/rechnungen/${storno.id}`)).json);
    expect(gelesen).toMatchObject({ kind: "storno", variant: null, deducts: [], net: -150_000 });
    expect(gelesen.lines.map((l) => l.deductionOf)).toEqual([null, id]);
  }, 30_000);

  it("schreibt Abschlagsrechnungen nicht über die API fest, auch mit allen Rechten", async () => {
    const bezahlt = { paymentMethod: "bereits_bezahlt", paidVia: "eBay", paidOn: today };
    const { id } = await created({ variant: "abschlag", externalSource: "auftrag", externalId: "A-18", ...bezahlt });
    const dienst = await token(["rechnungen:entwuerfe", "rechnungen:festschreiben"], { finalizeSource: "auftrag", finalizeUnpaid: true });
    const response = await call("POST", `/rechnungen/${id}/festschreiben`, {}, dienst);
    expect(response.status).toBe(422);
    expect(response.json.error.message).toMatch(/nur in Haben/);
    expect((await call("GET", `/rechnungen/${id}`)).json.status).toBe("draft");
  });
});

describe("Schema und OpenAPI: Abschlags- und Schlussrechnung (#3873)", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://localhost/haben",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "x".repeat(32),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "https://haben.example.de",
      HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY ?? Buffer.alloc(32).toString("base64"),
    });
  });

  const ID = "5f3e0000-0000-4000-8000-000000000000";
  it.each<[string, string, Record<string, unknown>]>([
    ["eine unbekannte Art", "variant", { variant: "teil" }],
    ["keine UUID", "deducts", { variant: "schluss", deducts: ["2026-001"] }],
    ["null statt einer Liste", "deducts", { variant: "schluss", deducts: null }],
    ["mehr als 50 Abschläge", "deducts", { variant: "schluss", deducts: Array.from({ length: 51 }, () => ID) }],
  ])("nimmt nicht an: %s", async (_, field, extra) => {
    const { draftCreateSchema, draftPatchSchema } = await import("./schemas.ts");
    const lines = [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }];
    for (const result of [draftCreateSchema.safeParse({ lines, ...extra }), draftPatchSchema.safeParse(extra)]) {
      expect(result.error?.issues[0]?.path[0]).toBe(field);
    }
  });

  it("beschreibt die Felder an Entwurf und Rechnung, deductionOf nur an der Position der Rechnung", async () => {
    const doc = (await import("./openapi.ts")).openApiDocument();
    type Schema = { required?: string[]; properties: Record<string, { items?: Schema }> };
    const { InvoiceDraftCreate, InvoiceDraftPatch, Invoice, InvoiceLineInput, Quote, RecurringInvoice } = doc.components.schemas as unknown as Record<
      string,
      Schema
    >;
    for (const input of [InvoiceDraftCreate!, InvoiceDraftPatch!]) {
      expect(JSON.stringify(input.properties.variant)).toMatch(/abschlag.*schluss/);
      expect(JSON.stringify(input.properties.deducts)).toMatch(/422/);
      // Fehlt deducts, heißt das etwas anderes als []; ein erzeugter Client darf die leere Liste nicht einsetzen
      expect(input.properties.deducts).not.toHaveProperty("default");
      expect(input.properties).not.toHaveProperty("advanceType");
      for (const field of ["variant", "deducts"]) expect(input.required ?? []).not.toContain(field);
    }
    expect(Invoice!.required).toEqual(expect.arrayContaining(["variant", "deducts"]));
    expect(Invoice!.properties.lines!.items!.required).toContain("deductionOf");
    expect(InvoiceLineInput!.properties).not.toHaveProperty("deductionOf");
    for (const other of [Quote!, RecurringInvoice!]) expect(other.properties.lines!.items!.properties).not.toHaveProperty("deductionOf");
    for (const [path, method] of [
      ["/rechnungen", "post"],
      ["/rechnungen/{id}", "patch"],
    ] as const) {
      const operation = (doc.paths[path] as Record<string, { responses: Record<string, { description: string }> }>)[method]!;
      expect(operation.responses["422"]!.description, path).toMatch(/Abschl[aä]g.*deducts/);
    }
  });
});
