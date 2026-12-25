import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/* PATCH an Rechnung, Angebot (#3967) und Lieferschein (#3989), während jemand denselben Entwurf in Haben ändert */

describe.skipIf(!testDatabaseUrl)("REST-API: Entwurf ändert sich während des PATCH (Postgres, #3967)", () => {
  type Rechnungen = typeof import("../rechnungen/index.ts");
  type DraftInput = Parameters<Rechnungen["updateDraft"]>[2];
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let mcpServer: typeof import("../mcp/server.ts");
  let rechnungen: Rechnungen;
  let sql: postgres.Sql;
  let contactId: string;
  let t: string;
  const actor = "test-user";
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const line = (unitPrice: number) => ({ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice, taxRate: 1900 });

  async function call(method: string, path: string, body?: unknown) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${path}`, {
        method,
        headers: { Authorization: `Bearer ${t}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: response.status, json: await response.json() };
  }

  /** Entwurf über 3.000,00 € aus der API */
  async function created() {
    const response = await call("POST", "/rechnungen", { contactId, issueDate: today, lines: [line(300_000)] });
    expect(response.status, JSON.stringify(response.json)).toBe(201);
    return response.json.id as string;
  }

  const editor = async (extra: Record<string, unknown> = {}): Promise<DraftInput> =>
    rechnungen.draftSchema.parse({ ...(await rechnungen.newDraftDefaults(today)), contactId, issueDate: today, lines: [line(300_000)], ...extra });

  const wartende = (n: number) =>
    vi.waitFor(async () => {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      expect(row!.n).toBe(n);
    }, 5_000);

  const TABELLE = { rechnungen: "invoices", angebote: "quotes", lieferscheine: "delivery_note_drafts" };

  /** Der PATCH liest den Entwurf und wartet; davor in der Schlange steht `inHaben` und schreibt zuerst */
  async function waehrend(id: string, inHaben: () => Promise<unknown>, body: Record<string, unknown>, art: keyof typeof TABELLE = "rechnungen") {
    let mensch!: Promise<unknown>;
    let patch!: ReturnType<typeof call>;
    await sql.begin(async (tx) => {
      await tx`select id from ${tx(TABELLE[art])} where id = ${id} for update`;
      mensch = inHaben();
      await wartende(1);
      patch = call("PATCH", `/${art}/${id}`, body);
      await wartende(2);
    });
    await mensch;
    return patch;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    mcpServer = await import("../mcp/server.ts");
    rechnungen = await import("../rechnungen/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    mcpServer.resetRateLimitForTests();
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, quote_lines, quotes, quote_number_counters,
      delivery_notes, delivery_note_drafts, delivery_note_number_counters, order_confirmations, order_confirmation_number_counters,
      invoice_lines, invoice_taxes, invoices, invoice_number_counters,
      contact_versions, contacts, articles, units, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    await mcp.setMcpEnabled(actor, true);
    const scopes = ["rechnungen:entwuerfe" as const, "angebote:entwuerfe" as const, "lieferscheine:entwuerfe" as const, "kontakte:schreiben" as const];
    t = (await mcp.createMcpToken({ name: "Auftragsverwaltung", days: 30, scopes }, new Date(), actor)).token;
    contactId = (await call("POST", "/kontakte", { name: "Beispiel GmbH", strasse: "Hafenweg 3", plz: "20457", ort: "Hamburg", email: "b@beispiel.example" }))
      .json.id;
  });

  it("behält, was jemand in Haben geändert hat, und setzt nur die genannten Felder", async () => {
    const id = await created();
    const intro = "In Haben geschrieben";
    const response = await waehrend(id, async () => rechnungen.updateDraft(actor, id, await editor({ intro, paymentTermDays: 30, lines: [line(200_000)] })), {
      note: "Danke",
    });
    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ note: "Danke", intro, paymentTermDays: 30, net: 200_000 });
  }, 15_000);

  it("macht eine Schlussrechnung nicht wieder zur normalen Rechnung ohne Abzug", async () => {
    const abschlag = await rechnungen.createDraft(actor, await editor({ variant: "abschlag", lines: [line(150_000)] }));
    await rechnungen.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    const id = await created();
    const response = await waehrend(id, async () => rechnungen.updateDraft(actor, id, await editor({ variant: "schluss", deducts: [abschlag.id] })), {
      note: "Danke",
    });
    expect(response.status, JSON.stringify(response.json)).toBe(200);
    expect(response.json).toMatchObject({ note: "Danke", variant: "schluss", deducts: [abschlag.id], net: 150_000 });
    const [row] = await sql`select variant, status, net, note from invoices where id = ${id}`;
    expect(row).toEqual({ variant: "schluss", status: "draft", net: 150_000, note: "Danke" });
  }, 15_000);

  it("ändert nichts mehr, wenn jemand den Entwurf inzwischen festgeschrieben hat", async () => {
    const id = await created();
    const response = await waehrend(id, () => rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand), { note: "Danke" });
    expect(response).toMatchObject({ status: 409, json: { error: { code: "conflict", message: expect.stringContaining("festgeschrieben") } } });
    const [row] = await sql`select status, note from invoices where id = ${id}`;
    expect(row).toMatchObject({ status: "final" });
    expect(row!.note).not.toBe("Danke");
  }, 15_000);

  it("meldet 404, wenn jemand den Entwurf inzwischen gelöscht hat", async () => {
    const id = await created();
    const response = await waehrend(id, () => rechnungen.deleteDraft(actor, id), { note: "Danke" });
    expect(response).toMatchObject({ status: 404, json: { error: { code: "not_found" } } });
  }, 15_000);

  it("bemerkt auch eine Änderung, während der Aufruf den Entwurf noch liest", async () => {
    const id = await created();
    const intro = "In Haben geschrieben";
    let patch!: ReturnType<typeof call>;
    await sql.begin(async (tx) => {
      // Der PATCH hat die Rechnung gelesen und wartet auf ihre Positionen
      await tx`lock table invoice_lines in access exclusive mode`;
      patch = call("PATCH", `/rechnungen/${id}`, { note: "Danke" });
      await wartende(1);
      await tx`update invoices set intro = ${intro} where id = ${id}`;
    });
    expect(await patch).toMatchObject({ status: 200, json: { note: "Danke", intro } });
  }, 15_000);

  describe("Angebot", () => {
    /** Entwurf über 3.000,00 € aus der API */
    async function angebot() {
      const response = await call("POST", "/angebote", { contactId, issueDate: today, lines: [line(300_000)] });
      expect(response.status, JSON.stringify(response.json)).toBe(201);
      return response.json.id as string;
    }

    /** Speichern im Editor: der ganze Entwurf mit den Änderungen aus `extra` */
    async function speichern(id: string, extra: Record<string, unknown>) {
      const { quote, lines } = (await rechnungen.getQuote(id))!;
      const input = rechnungen.quoteDraftSchema.parse({ ...rechnungen.quoteDraftInputOf(quote, lines), ...extra });
      return () => rechnungen.updateQuoteDraft(actor, id, input);
    }

    it("behält, was jemand in Haben geändert hat, samt Gesamtrabatt und Zahlungsplan", async () => {
      const id = await angebot();
      const inHaben = {
        intro: "In Haben geschrieben",
        lines: [line(200_000)],
        discount: { kind: "prozent", value: 1000 },
        paymentPlan: [
          { label: "Anzahlung", share: { kind: "prozent", value: 3000 }, due: "Auftragserteilung" },
          { label: "Rest", share: { kind: "rest" }, due: "Abnahme" },
        ],
      };
      const response = await waehrend(id, await speichern(id, inHaben), { note: "Danke" }, "angebote");
      expect(response.status).toBe(200);
      expect(response.json).toMatchObject({ note: "Danke", intro: inHaben.intro, net: 180_000 });
      expect((await rechnungen.getQuote(id))!.quote.paymentPlan).toEqual(inHaben.paymentPlan);
    }, 15_000);

    it("ändert nichts mehr, wenn jemand das Angebot inzwischen festgeschrieben hat", async () => {
      const id = await angebot();
      const response = await waehrend(id, () => rechnungen.finalizeQuote(actor, id), { note: "Danke" }, "angebote");
      expect(response).toMatchObject({ status: 409, json: { error: { code: "conflict", message: expect.stringContaining("festgeschrieben") } } });
      const [row] = await sql`select status, note from quotes where id = ${id}`;
      expect(row!.status).not.toBe("draft");
      expect(row!.note).not.toBe("Danke");
    }, 15_000);

    it("meldet 404, wenn jemand den Entwurf inzwischen gelöscht hat", async () => {
      const id = await angebot();
      const response = await waehrend(id, () => rechnungen.deleteQuoteDraft(actor, id), { note: "Danke" }, "angebote");
      expect(response).toMatchObject({ status: 404, json: { error: { code: "not_found" } } });
    }, 15_000);

    it("bemerkt auch eine Änderung, während der Aufruf den Entwurf noch liest", async () => {
      const id = await angebot();
      const intro = "In Haben geschrieben";
      let patch!: ReturnType<typeof call>;
      await sql.begin(async (tx) => {
        await tx`lock table quote_lines in access exclusive mode`;
        patch = call("PATCH", `/angebote/${id}`, { note: "Danke" });
        await wartende(1);
        await tx`update quotes set intro = ${intro} where id = ${id}`;
      });
      expect(await patch).toMatchObject({ status: 200, json: { note: "Danke", intro } });
    }, 15_000);
  });

  it("lässt eine Rechnung aus Lieferscheinen (#3546) nur in Haben ändern", async () => {
    const lieferschein = await call("POST", "/lieferscheine", {
      contactId,
      issueDate: today,
      deliveryDate: today,
      lines: [{ description: "Leihgerät", quantity: 1000, unit: "Stk." }],
    });
    const note = await rechnungen.finalizeDeliveryNote(actor, lieferschein.json.id);
    const { id } = await rechnungen.deliveryNotesToInvoice(actor, [note.id], today);
    const response = await call("PATCH", `/rechnungen/${id}`, { lines: [line(100_000)] });
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json)).toContain("Lieferscheinen");
    expect(await sql`select delivery_note_id from invoice_lines where invoice_id = ${id}`).toMatchObject([{ delivery_note_id: note.id }]);
  });

  it("ersetzt eine stornierte Rechnung aus Lieferscheinen nur in Haben: Sonst wären sie wieder offen (#3546)", async () => {
    const lieferschein = await call("POST", "/lieferscheine", {
      contactId,
      issueDate: today,
      deliveryDate: today,
      lines: [{ description: "Leihgerät", quantity: 1000, unit: "Stk." }],
    });
    const note = await rechnungen.finalizeDeliveryNote(actor, lieferschein.json.id);
    const { id } = await rechnungen.deliveryNotesToInvoice(actor, [note.id], today);
    const ausLieferschein = async () => {
      const { draftInputOf } = await import("../rechnungen/external-reference.ts");
      const { invoice, lines } = (await rechnungen.getInvoice(id))!;
      const input = draftInputOf(invoice, lines);
      return { ...input, lines: input.lines.map((l) => ({ ...l, unitPrice: 5000 })) };
    };
    await rechnungen.updateDraft(actor, id, await ausLieferschein());
    await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, id, today);
    const response = await call("POST", "/rechnungen", { contactId, issueDate: today, replacesInvoiceId: id, lines: [line(5000)] });
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json)).toContain("Lieferscheinen");
    // Auch nicht nachträglich an einem gewöhnlichen Entwurf
    expect((await call("PATCH", `/rechnungen/${await created()}`, { replacesInvoiceId: id })).status).toBe(409);
  });

  it("ersetzt eine stornierte Rechnung zur Auftragsbestätigung nur in Haben: Sonst fehlte der Bezug (#3546)", async () => {
    const { confirmation } = await rechnungen.createOrderConfirmation(
      actor,
      rechnungen.directConfirmationSchema.parse({ contactId, issueDate: today, lines: [line(5000)] }),
      today,
      { id: crypto.randomUUID() },
    );
    const { id } = await rechnungen.confirmationToInvoice(actor, confirmation.id, today);
    await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, id, today);
    const response = await call("POST", "/rechnungen", { contactId, issueDate: today, replacesInvoiceId: id, lines: [line(5000)] });
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.json)).toContain("Auftragsbestätigung");
    expect((await call("PATCH", `/rechnungen/${await created()}`, { replacesInvoiceId: id })).status).toBe(409);
  });

  describe("Lieferschein (#3989)", () => {
    const stueck = (description: string, quantity: number) => ({ description, quantity, unit: "Stk." });
    const angaben = () => ({ issueDate: today, deliveryDate: today, note: "", deliveryAddress: null, contactId, recipient: null });

    /** Freier Entwurf über 1 Stück */
    async function frei() {
      const response = await call("POST", "/lieferscheine", { contactId, issueDate: today, deliveryDate: today, lines: [stueck("Leihgerät", 1000)] });
      expect(response.status, JSON.stringify(response.json)).toBe(201);
      return response.json.id as string;
    }

    /** Entwurf über alle 20 Stück einer Auftragsbestätigung */
    async function zurBestaetigung() {
      const input = rechnungen.directConfirmationSchema.parse({
        contactId,
        issueDate: today,
        lines: [{ ...stueck("Bausatz", 20_000), unitPrice: 2500, taxRate: 1900 }],
      });
      const { confirmation } = await rechnungen.createOrderConfirmation(actor, input, today, { id: crypto.randomUUID() });
      const response = await call("POST", "/lieferscheine", { orderConfirmationId: confirmation.id });
      expect(response.status, JSON.stringify(response.json)).toBe(201);
      return response.json.id as string;
    }

    it("behält Positionen und Lieferdatum, die jemand in Haben geändert hat", async () => {
      const id = await frei();
      const inHaben = { ...angaben(), deliveryDate: "2030-01-15", lines: [stueck("Vorführgerät", 5000)] };
      const response = await waehrend(id, () => rechnungen.updateFreeDeliveryNoteDraft(actor, id, inHaben), { note: "Danke" }, "lieferscheine");
      expect(response).toMatchObject({ status: 200, json: { note: "Danke", deliveryDate: "2030-01-15", lines: [stueck("Vorführgerät", 5000)] } });
    }, 15_000);

    it("behält zur Auftragsbestätigung die Menge aus Haben", async () => {
      const id = await zurBestaetigung();
      const inHaben = { issueDate: today, deliveryDate: "2030-01-15", note: "", lines: [{ position: 1, quantity: 3000 }] };
      const response = await waehrend(id, () => rechnungen.updateDeliveryNoteDraft(actor, id, inHaben), { note: "Danke" }, "lieferscheine");
      expect(response).toMatchObject({ status: 200, json: { note: "Danke", deliveryDate: "2030-01-15", lines: [{ position: 1, quantity: 3000 }] } });
    }, 15_000);

    it("ändert nichts mehr, wenn jemand den Lieferschein inzwischen festgeschrieben hat", async () => {
      const id = await frei();
      const response = await waehrend(id, () => rechnungen.finalizeDeliveryNote(actor, id), { note: "Danke" }, "lieferscheine");
      expect(response).toMatchObject({ status: 409, json: { error: { code: "conflict", message: expect.stringContaining("festgeschrieben") } } });
      expect((await rechnungen.getDeliveryNote(id))!.note).not.toBe("Danke");
    }, 15_000);

    it("meldet 404, wenn jemand den Entwurf inzwischen gelöscht hat", async () => {
      const id = await frei();
      const response = await waehrend(id, () => rechnungen.deleteDeliveryNoteDraft(actor, id), { note: "Danke" }, "lieferscheine");
      expect(response).toMatchObject({ status: 404, json: { error: { code: "not_found" } } });
    }, 15_000);

    it("bemerkt auch eine Änderung, während der Aufruf den Entwurf noch liest", async () => {
      const id = await zurBestaetigung();
      let patch!: ReturnType<typeof call>;
      await sql.begin(async (tx) => {
        // Der PATCH hat den Entwurf gelesen und wartet auf die Bestätigung
        await tx`lock table order_confirmations in access exclusive mode`;
        patch = call("PATCH", `/lieferscheine/${id}`, { note: "Danke" });
        await wartende(1);
        await tx`update delivery_note_drafts set delivery_date = '2030-01-15' where id = ${id}`;
      });
      expect(await patch).toMatchObject({ status: 200, json: { note: "Danke", deliveryDate: "2030-01-15" } });
    }, 15_000);
  });
});

describe("Aufruf von vorn, wenn sich der Entwurf inzwischen geändert hat (#3967)", () => {
  const request = {} as import("./http.ts").ApiRequest;

  it("gibt nach drei Versuchen mit 409 auf und sagt, dass nichts gespeichert ist", async () => {
    const { repeatWhenDraftChanged } = await import("./draft-changed.ts");
    const attempt = vi.fn(async () => null);
    expect(await repeatWhenDraftChanged(attempt)(request)).toMatchObject({
      status: 409,
      body: { error: { code: "conflict", message: expect.stringMatching(/mehrmals geändert.*Nichts gespeichert.*noch einmal/) } },
    });
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it("nimmt die erste Antwort und wiederholt danach nicht mehr", async () => {
    const { repeatWhenDraftChanged } = await import("./draft-changed.ts");
    const attempt = vi.fn(async () => (attempt.mock.calls.length < 2 ? null : { status: 200 }));
    expect(await repeatWhenDraftChanged(attempt)(request)).toEqual({ status: 200 });
    expect(attempt).toHaveBeenCalledTimes(2);
  });
});
