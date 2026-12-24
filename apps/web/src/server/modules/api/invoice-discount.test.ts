import { DISCOUNT_AMOUNT_MAX } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/* Gesamtrabatt an Rechnungsentwürfen über die REST-API (#3873): dieselben Regeln und Summen wie im Editor */

type Discount = { kind: "prozent" | "betrag"; value: number };
const TOO_HIGH = "Der Gesamtrabatt ist höher als die Summe der Positionen";

describe.skipIf(!testDatabaseUrl)("REST-API: Gesamtrabatt (Postgres, #3873)", () => {
  type Scope = import("../mcp/index.ts").TokenScope;
  let api: typeof import("./index.ts");
  let schemas: typeof import("./schemas.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  let contactId: string;
  let t: string;
  const actor = "test-user";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());

  const line = (unitPrice: number, taxRate: 1900 | 700 = 1900, quantity = 1000) => ({ description: "Beratung", quantity, unit: "Std.", unitPrice, taxRate });
  /** 3.000,00 € zu 19 % und 3 × 49,90 € zu 7 % */
  const LINES = [line(300_000), line(4_990, 700, 3000)];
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

  const taxes = async (id: string) =>
    (await sql`select rate, base, tax from invoice_taxes where invoice_id = ${id} order by rate desc`).map((r) => [r.rate, r.base, r.tax]);

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    schemas = await import("./schemas.ts");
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
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices, invoice_number_counters,
      contact_versions, contacts, articles, units, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    t = await token(["rechnungen:entwuerfe", "kontakte:schreiben"]);
    contactId = (await call("POST", "/kontakte", { name: "Beispiel GmbH", strasse: "Hafenweg 3", plz: "20457", ort: "Hamburg", email: "b@beispiel.example" }))
      .json.id;
  });

  describe("Summen, von Hand gerechnet", () => {
    it.each<[string, Discount, string, number[][], { net: number; tax: number; gross: number }]>([
      // 3.000,00 − 150,00 und 149,70 − 7,49
      [
        "5 %, netto",
        { kind: "prozent", value: 500 },
        "netto",
        [
          [1900, 285_000, 54_150],
          [700, 14_221, 995],
        ],
        { net: 299_221, tax: 55_145, gross: 354_366 },
      ],
      // 100,01 € im Verhältnis 3.000,00 zu 149,70: 95,26 und 4,75
      [
        "100,01 €, netto",
        { kind: "betrag", value: 10_001 },
        "netto",
        [
          [1900, 290_474, 55_190],
          [700, 14_495, 1_015],
        ],
        { net: 304_969, tax: 56_205, gross: 361_174 },
      ],
      // Brutto 2.850,00 und 142,21
      [
        "5 %, brutto",
        { kind: "prozent", value: 500 },
        "brutto",
        [
          [1900, 239_496, 45_504],
          [700, 13_291, 930],
        ],
        { net: 252_787, tax: 46_434, gross: 299_221 },
      ],
      // Brutto 2.904,74 und 144,95
      [
        "100,01 €, brutto",
        { kind: "betrag", value: 10_001 },
        "brutto",
        [
          [1900, 244_096, 46_378],
          [700, 13_547, 948],
        ],
        { net: 257_643, tax: 47_326, gross: 304_969 },
      ],
    ])("%s", async (_, discount, priceMode, stored, sums) => {
      const invoice = await created({ discount, priceMode });
      expect(invoice).toMatchObject({ status: "draft", discount, ...sums });
      expect(await taxes(invoice.id)).toEqual(stored);
      expect((await call("GET", `/rechnungen/${invoice.id}`)).json).toMatchObject({ discount, ...sums });
    });

    it("der Rundungscent eines festen Betrags bleibt auf der Rechnung", async () => {
      // 1,01 € auf zweimal 100,00 €: je 0,505 €, gerundet 0,51 und 0,51; den überzähligen Cent trägt der erste Satz
      const invoice = await created({ lines: [line(10_000), line(10_000, 700)], discount: { kind: "betrag", value: 101 } });
      expect(await taxes(invoice.id)).toEqual([
        [1900, 9_950, 1_891],
        [700, 9_949, 696],
      ]);
      expect(invoice.net).toBe(19_899);
    });

    it("in Fremdwährung steht der Betrag in der Währung der Rechnung, die Summen in Euro", async () => {
      const invoice = await created({ currency: "CHF", exchangeRate: "0,95", lines: [line(10_000)], discount: { kind: "betrag", value: 1_000 } });
      // 90,00 CHF : 0,95 = 94,74 €; 17,10 CHF : 0,95 = 18,00 €
      expect(invoice).toMatchObject({ currency: "CHF", discount: { kind: "betrag", value: 1_000 }, net: 9_474, tax: 1_800, gross: 11_274 });
    });
  });

  it.each<[string, Discount, string]>([
    ["Prozent, netto", { kind: "prozent", value: 750 }, "netto"],
    ["Prozent, brutto", { kind: "prozent", value: 750 }, "brutto"],
    ["Betrag, netto", { kind: "betrag", value: 10_001 }, "netto"],
    ["Betrag, brutto", { kind: "betrag", value: 10_001 }, "brutto"],
  ])(
    "gleicht dem Entwurf aus dem Editor, auch festgeschrieben: %s",
    async (_, discount, priceMode) => {
      const ueberApi = await created({ discount, priceMode, format: "xrechnung-ubl" });
      const eingabe = { ...(await rechnungen.newDraftDefaults(today)), ...draft({ discount, priceMode, format: "xrechnung-ubl" }) };
      const ausEditor = await rechnungen.createDraft(actor, rechnungen.draftSchema.parse(eingabe));

      // PDF und XML lesen nur diese Werte (documentFor)
      const gespeichert = async (id: string) => {
        const [{ id: _id, created_at: _created, updated_at: _updated, ...invoice }] = (await sql`select * from invoices where id = ${id}`) as [postgres.Row];
        const lines = await sql`select * from invoice_lines where invoice_id = ${id} order by position`;
        return { invoice, lines: lines.map(({ id: _line, invoice_id: _invoice, ...rest }) => rest), taxes: await taxes(id) };
      };
      expect(await gespeichert(ueberApi.id)).toEqual(await gespeichert(ausEditor.id));

      const xml = async (id: string) => {
        const final = await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
        expect(final.xml).toContain("AllowanceTotalAmount");
        return final.xml!.replaceAll(final.number!, "NUMMER");
      };
      expect(await xml(ueberApi.id)).toBe(await xml(ausEditor.id));
    },
    30_000,
  );

  describe("Ändern", () => {
    it("ohne discount bleibt der Rabatt, null entfernt ihn, ein anderer ersetzt ihn", async () => {
      const { id } = await created({ discount: { kind: "betrag", value: 10_001 } });
      const url = `/rechnungen/${id}`;
      expect((await call("PATCH", url, { note: "Danke" })).json).toMatchObject({ note: "Danke", discount: { kind: "betrag", value: 10_001 }, net: 304_969 });
      expect((await call("PATCH", url, { discount: { kind: "prozent", value: 500 } })).json).toMatchObject({
        discount: { kind: "prozent", value: 500 },
        net: 299_221,
      });
      // Prozent folgt den neuen Positionen
      expect((await call("PATCH", url, { lines: [line(10_000)] })).json).toMatchObject({ discount: { kind: "prozent", value: 500 }, net: 9_500, tax: 1_805 });
      const ohne = await call("PATCH", url, { discount: null });
      expect(ohne.json).toMatchObject({ discount: null, net: 10_000, tax: 1_900, gross: 11_900 });
      expect(ohne.json.lines).toHaveLength(1);
    });

    it("rechnet an einem Entwurf aus Haben nach dessen Positionsrabatten, und die bleiben", async () => {
      const entwurf = await rechnungen.createDraft(
        actor,
        rechnungen.draftSchema.parse({
          ...(await rechnungen.newDraftDefaults(today)),
          ...draft({ lines: [{ ...line(10_000), discount: { kind: "prozent", value: 1000 } }], discount: { kind: "betrag", value: 500 } }),
        }),
      );
      const url = `/rechnungen/${entwurf.id}`;
      expect((await call("GET", url)).json).toMatchObject({ discount: { kind: "betrag", value: 500 }, net: 8_500 });
      // 100,00 − 10 % = 90,00; davon 10 %
      expect((await call("PATCH", url, { discount: { kind: "prozent", value: 1000 } })).json).toMatchObject({ net: 8_100 });
      expect((await sql`select discount_percent from invoice_lines where invoice_id = ${entwurf.id}`)[0]).toEqual({ discount_percent: 1000 });
    });
  });

  describe("Rabatt höher als die Summe: 422 am Feld discount", () => {
    const abgelehnt = (response: { status: number; json: unknown }) => {
      expect(response.status).toBe(422);
      expect(response.json).toMatchObject({ error: { code: "unprocessable", issues: [{ path: "discount", message: TOO_HIGH }] } });
    };

    it("bis zur Summe erlaubt, ein Cent mehr nicht", async () => {
      expect(await created({ lines: [line(10_000)], discount: { kind: "betrag", value: 10_000 } })).toMatchObject({ net: 0, tax: 0, gross: 0 });
      expect(await created({ lines: [line(10_000)], discount: { kind: "prozent", value: 10_000 } })).toMatchObject({ net: 0, tax: 0, gross: 0 });
      abgelehnt(await call("POST", "/rechnungen", draft({ lines: [line(10_000)], discount: { kind: "betrag", value: 10_001 } })));
    });

    it("Summe 0 und Sätze mit verschiedenen Vorzeichen", async () => {
      abgelehnt(await call("POST", "/rechnungen", draft({ lines: [line(0)], discount: { kind: "prozent", value: 500 } })));
      abgelehnt(await call("POST", "/rechnungen", draft({ lines: [line(10_000), line(-1_000, 700)], discount: { kind: "prozent", value: 500 } })));
    });

    it("PATCH mit zu hohem Rabatt oder zu kleinen Positionen lässt den Entwurf, wie er ist", async () => {
      const vorher = await created({ discount: { kind: "betrag", value: 10_001 } });
      const url = `/rechnungen/${vorher.id}`;
      abgelehnt(await call("PATCH", url, { discount: { kind: "betrag", value: 400_000 } }));
      abgelehnt(await call("PATCH", url, { note: "Neu", lines: [line(10_000)] }));
      expect((await call("GET", url)).json).toEqual(vorher);
      // Beides zusammen geht
      expect((await call("PATCH", url, { lines: [line(10_000)], discount: null })).status).toBe(200);
    });

    it("mit einem zweiten Fehler 400 und beide Felder", async () => {
      const response = await call(
        "POST",
        "/rechnungen",
        draft({ lines: [line(100)], discount: { kind: "betrag", value: 101 }, paymentMethod: "bereits_bezahlt", paidVia: "eBay" }),
      );
      expect(response.status).toBe(400);
      expect(response.json.error.issues.map((i: { path: string }) => i.path).sort()).toEqual(["discount", "paidOn"]);
    });

    it("prüft beim Speichern noch einmal gegen die Positionen, die dann gelten", async () => {
      const { id } = await created({ lines: [line(10_000)] });
      let wartend!: ReturnType<typeof call>;
      await sql.begin(async (tx) => {
        await tx`select id from invoices where id = ${id} for update`;
        // Der Aufruf hat noch 100,00 € gelesen und wartet auf die Sperre; inzwischen sinkt die Position auf 10,00 €
        wartend = call("PATCH", `/rechnungen/${id}`, { discount: { kind: "betrag", value: 5_000 } });
        await vi.waitFor(async () => {
          const [{ n }] = (await sql`select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`) as unknown as [{ n: number }];
          expect(n).toBe(1);
        }, 5_000);
        await tx`update invoice_lines set unit_price = 1000, net = 1000 where invoice_id = ${id}`;
      });
      const response = await wartend;
      expect(response.status).toBe(422);
      expect(response.json).toMatchObject({ error: { code: "unprocessable", issues: [{ path: "discount", message: `${TOO_HIGH}.` }] } });
      expect((await call("GET", `/rechnungen/${id}`)).json.discount).toBeNull();
    }, 15_000);
  });

  it("nimmt bei einem Kunden mit festem Steuersatz die Positionen mit diesem Satz als Grundlage wie der Editor", async () => {
    await stammdaten.updateContact(actor, contactId, {
      ...(await stammdaten.getContact(contactId))!.contact,
      taxTreatment: "drittland",
    } as never);
    // Mit den gesendeten Sätzen hätten die Summen verschiedene Vorzeichen, mit 0 % für alle bleiben 90,00 €
    const invoice = await created({ lines: [line(10_000), line(-1_000, 700)], discount: { kind: "prozent", value: 1000 } });
    expect(invoice).toMatchObject({ taxTreatment: "drittland", net: 8_100, tax: 0 });
  });

  it("lehnt eine ungültige Angabe beim Anlegen und Ändern mit 400 am Feld ab", async () => {
    const { id } = await created();
    for (const [method, path, body] of [
      ["POST", "/rechnungen", draft({ discount: { kind: "betrag", value: 0 } })],
      ["PATCH", `/rechnungen/${id}`, { discount: { kind: "betrag", value: 0 } }],
    ] as const) {
      const response = await call(method, path, body);
      expect(response.status, method).toBe(400);
      expect(response.json).toMatchObject({ error: { code: "validation_failed", issues: [{ path: "discount.value" }] } });
    }
  });

  it("Positionsrabatte setzt weiter nur Haben", async () => {
    const response = await call("POST", "/rechnungen", draft({ lines: [{ ...line(10_000), discount: { kind: "prozent", value: 1000 } }] }));
    expect(response.status).toBe(400);
  });

  it("ohne Rabatt steht null, am Storno der Betrag mit Minus", async () => {
    expect(await created()).toMatchObject({ discount: null, net: 314_970 });
    const { id } = await created({ discount: { kind: "betrag", value: 10_001 } });
    await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    const storno = await rechnungen.cancelInvoice(actor, id, today);
    expect(schemas.invoiceSchema.parse((await call("GET", `/rechnungen/${storno.id}`)).json)).toMatchObject({
      kind: "storno",
      discount: { kind: "betrag", value: -10_001 },
      net: -304_969,
    });
  }, 30_000);

  it("das Storno einer Korrektur trägt den Betrag wieder ohne Minus", async () => {
    const { id } = await created({ discount: { kind: "betrag", value: 10_001 } });
    await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    // Nur die Position zu 19 % mit ihrem Anteil am Rabatt; die ganze Rechnung wäre ein Storno
    const [erste] = (await rechnungen.getInvoice(id))!.lines;
    const entwurf = await rechnungen.createCorrection(actor, id, today, { kind: "positionen", lineIds: [erste!.id] });
    const korrektur = await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    expect((await call("GET", `/rechnungen/${korrektur.id}`)).json).toMatchObject({ kind: "korrektur", discount: { kind: "betrag", value: -9_526 } });
    // Das Storno der Rechnung gibt auch ihrer Korrektur eins
    await rechnungen.cancelInvoice(actor, id, today);
    const [storno] = await sql`select id from invoices where kind = 'storno' and corrects_id = ${korrektur.id}`;
    expect((await call("GET", `/rechnungen/${storno!.id}`)).json).toMatchObject({ kind: "storno", discount: { kind: "betrag", value: 9_526 } });
  }, 30_000);

  it("dieselbe externe Referenz mit anderem Rabatt liefert die vorhandene Rechnung unverändert", async () => {
    const reference = { externalSource: "auftrag", externalId: "A-17" };
    const erste = await created({ ...reference, discount: { kind: "prozent", value: 500 } });
    const zweite = await call("POST", "/rechnungen", draft({ ...reference, discount: { kind: "prozent", value: 2000 } }));
    expect(zweite.status).toBe(200);
    expect(zweite.json).toEqual(erste);
  });

  it("Festschreiben über die API bleibt, wie es ist, auch mit Gesamtrabatt", async () => {
    const { id } = await created({
      externalSource: "auftrag",
      externalId: "A-18",
      discount: { kind: "prozent", value: 500 },
      paymentMethod: "bereits_bezahlt",
      paidVia: "eBay",
      paidOn: today,
    });
    const dienst = await token(["rechnungen:entwuerfe", "rechnungen:festschreiben"], { finalizeSource: "auftrag" });
    const response = await call("POST", `/rechnungen/${id}/festschreiben`, {}, dienst);
    expect(response.status, JSON.stringify(response.json)).toBe(200);
    expect(response.json).toMatchObject({ status: "final", festgeschrieben: true, discount: { kind: "prozent", value: 500 }, gross: 354_366 });
  }, 30_000);
});

describe("Schema und OpenAPI: Gesamtrabatt (#3873)", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://localhost/haben",
      BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "x".repeat(32),
      BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? "https://haben.example.de",
      HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY ?? Buffer.alloc(32).toString("base64"),
    });
  });

  it.each([
    ["0", { kind: "betrag", value: 0 }],
    ["0 %", { kind: "prozent", value: 0 }],
    ["negativ", { kind: "betrag", value: -500 }],
    ["über 100 %", { kind: "prozent", value: 10_001 }],
    ["kein ganzer Cent", { kind: "betrag", value: 1.5 }],
    ["Text", { kind: "prozent", value: "10" }],
    ["unbekannte Art", { kind: "skonto", value: 100 }],
    ["ohne Art", { value: 100 }],
    ["mehr als der höchste Betrag", { kind: "betrag", value: DISCOUNT_AMOUNT_MAX + 1 }],
    ["unbekanntes Feld bei Prozent", { kind: "prozent", value: 100, grund: "Treue" }],
    ["unbekanntes Feld beim Betrag", { kind: "betrag", value: 100, grund: "Treue" }],
    ["nur eine Zahl", 500],
  ])("nimmt nicht an: %s", async (_, discount) => {
    const { draftCreateSchema, draftPatchSchema } = await import("./schemas.ts");
    const lines = [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }];
    for (const result of [draftCreateSchema.safeParse({ lines, discount }), draftPatchSchema.safeParse({ discount })]) {
      expect(result.error?.issues[0]?.path[0]).toBe("discount");
    }
    expect(draftCreateSchema.safeParse({ lines, discount: { kind: "prozent", value: 10_000 } }).success).toBe(true);
  });

  it("beschreibt discount an Entwurf und Rechnung, nicht an der Position", async () => {
    const doc = (await import("./openapi.ts")).openApiDocument();
    type Schema = { required?: string[]; properties: Record<string, unknown> };
    const { InvoiceDraftCreate, InvoiceDraftPatch, Invoice, InvoiceLineInput } = doc.components.schemas as unknown as Record<string, Schema>;
    for (const input of [InvoiceDraftCreate!, InvoiceDraftPatch!]) {
      const text = JSON.stringify(input.properties.discount);
      expect(text).toContain('"minimum":1,"maximum":10000');
      expect(text).toContain('"additionalProperties":false');
      expect(text).toMatch(/Basispunkte.*Cent/);
      expect(input.required ?? []).not.toContain("discount");
    }
    expect(Invoice!.required).toContain("discount");
    expect(InvoiceLineInput!.properties).not.toHaveProperty("discount");
    for (const [path, method] of [
      ["/rechnungen", "post"],
      ["/rechnungen/{id}", "patch"],
    ] as const) {
      const operation = (doc.paths[path] as Record<string, { responses: Record<string, { description: string }> }>)[method]!;
      expect(operation.responses["422"]!.description, path).toMatch(/Gesamtrabatt/);
    }
  });
});
