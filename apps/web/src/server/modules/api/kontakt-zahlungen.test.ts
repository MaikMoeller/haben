import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("REST-API GET /kontakte/{id}/zahlungen (Postgres, #104)", () => {
  const actor = "kontakt-zahlungen";
  const heute = "2026-09-30";
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let lesen: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user" (id, name, email, role) values (${actor}, 'Test', 'zahlung@example.test', 'inhaber')`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Musterbetrieb', 'Hafenweg 4', '20457', 'Hamburg', 'firma@example.test', '198/113/10010', 'DE123456789', 'HH',
        'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    bank = await import("../bank/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    await (await import("../mcp/index.ts")).setMcpEnabled(actor, true);
    lesen = await token("rechnungen:lesen");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function token(scope: import("../mcp/index.ts").TokenScope) {
    const { createMcpToken } = await import("../mcp/index.ts");
    return (await createMcpToken({ name: "Backoffice", days: 30, scopes: [scope] }, new Date(), actor)).token;
  }

  async function get(id: string, query = "", value = lesen) {
    const { handleApiRequest } = await import("./index.ts");
    return handleApiRequest(new Request(`http://localhost:3000/api/v1/kontakte/${id}/zahlungen${query}`, { headers: { Authorization: `Bearer ${value}` } }));
  }

  async function kunde() {
    const { createContact } = await import("../stammdaten/index.ts");
    const { id } = await createContact(actor, {
      kundennummer: "",
      name: "Erika Beispiel",
      strasse: "Hafenweg 3",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    return id;
  }

  async function rechnung(contactId: string, replacesInvoiceId?: string) {
    const entwurf = await rechnungen.createDraft(actor, {
      ...(await rechnungen.newDraftDefaults(replacesInvoiceId ? "2026-09-16" : "2026-09-01")),
      contactId,
      replacesInvoiceId: replacesInvoiceId ?? null,
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 10_000, taxRate: 1900 }],
    });
    return rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
  }

  it("verlangt Rechnungsleserecht und prüft die Seitengrenzen auch ohne Treffer", async () => {
    const id = crypto.randomUUID();
    expect((await get(id, "", await token("kontakte:lesen"))).status).toBe(403);
    for (const query of ["?offset=-1", "?limit=501", "?contactId=abc"]) expect((await get(id, query)).status).toBe(400);
    expect(await (await get(id)).json()).toEqual({ data: [], total: 0, offset: 0, limit: 100 });
  });

  it("trennt gleichnamige Kunden und blättert über Bank, Kasse und Gegenzeile am selben Tag", async () => {
    const id = await kunde();
    const a = await rechnung(id);
    const b = await rechnung(id);
    const fremd = await rechnung(await kunde());
    const konto = await bank.createAccount(actor, { name: "Testkonto", iban: "DE89370400440532013000" });
    const { transactionId } = await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-09-05",
      counterpartyName: "Erika Beispiel",
      amount: 4_000,
    });
    await bank.allocate(actor, { kind: "invoice", invoiceId: a.id, transactionId, amount: 4_000 });
    const date = "2026-09-10";
    await bank.createCashInvoiceEntry(actor, { invoiceId: fremd.id, date, amount: 3_000 }, heute);
    const bar = await bank.createCashInvoiceEntry(actor, { invoiceId: b.id, date, amount: 5_000 }, heute);
    await bank.reverseCashEntry(actor, bar.id, date);
    const seite = await get(id.toUpperCase(), "?limit=2");
    expect(seite.status).toBe(200);
    expect(await seite.json()).toEqual({
      data: [
        { id: expect.any(String), invoiceId: a.id, date: "2026-09-05", amount: 4_000, kind: "bank", reverses: null },
        { id: bar.id, invoiceId: b.id, date, amount: 5_000, kind: "kasse", reverses: null },
      ],
      total: 3,
      limit: 2,
      offset: 0,
    });
    expect(await (await get(id, "?offset=2")).json()).toEqual({
      data: [{ id: expect.any(String), invoiceId: b.id, date, amount: -5_000, kind: "kasse", reverses: bar.id }],
      total: 3,
      limit: 100,
      offset: 2,
    });
    expect(await (await get(id, "?offset=3")).json()).toEqual({ data: [], total: 3, limit: 100, offset: 3 });
  }, 30_000);

  it("führt beide Seiten einer Verrechnung und die Ausbuchung getrennt auf", async () => {
    const { contactPaymentsSchema } = await import("./kontakt-zahlungen.ts");
    const contactId = await kunde();
    const original = await rechnung(contactId);
    const entwurf = await rechnungen.createDraft(
      actor,
      {
        ...(await rechnungen.newDraftDefaults("2026-09-05")),
        contactId,
        lines: [{ description: "Nachlass", quantity: 1000, unit: "Psch.", unitPrice: -2_000, taxRate: 1900 }],
      },
      { kind: "korrektur", correctsId: original.id },
    );
    const korrektur = await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    await rechnungen.settleInvoices(actor, {
      invoiceId: original.id,
      counterInvoiceId: korrektur.id,
      amount: 2_380,
      date: "2026-09-06",
      note: "Nachlass",
    });
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: original.id, date: heute, amount: 9_520 });
    const { data, total } = contactPaymentsSchema.parse(await (await get(contactId)).json());
    expect(total).toBe(3);
    expect(data.slice(0, 2)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ invoiceId: original.id, kind: "verrechnung", amount: 2_380 }),
        expect.objectContaining({ invoiceId: korrektur.id, kind: "verrechnung", amount: -2_380 }),
      ]),
    );
    expect(data[2]).toMatchObject({ invoiceId: original.id, kind: "ausbuchung", amount: 9_520 });

    // Beide Seiten haben denselben Wirktag und Zeitstempel. Auch beim Blättern entscheidet die ID.
    const ids = data
      .slice(0, 2)
      .map((zeile) => zeile.id)
      .sort();
    for (const [offset, id] of ids.entries()) {
      expect(await (await get(contactId, `?limit=1&offset=${offset}`)).json()).toMatchObject({ data: [{ id }], total: 3 });
    }

    const korrekturzeile = data.find((z) => z.invoiceId === korrektur.id)!;
    await rechnungen.reverseInvoiceSettlement(actor, korrekturzeile.id, "2026-10-01");
    const aufgehoben = contactPaymentsSchema.parse(await (await get(contactId)).json());
    expect(aufgehoben.total).toBe(5);
    expect(aufgehoben.data).toContainEqual(
      expect.objectContaining({ invoiceId: korrektur.id, amount: 2_380, kind: "verrechnung", reverses: korrekturzeile.id }),
    );
  }, 30_000);

  it("zählt eine auf die Ersatzrechnung übertragene Zahlung nur einmal am ursprünglichen Beleg", async () => {
    const id = await kunde();
    const original = await rechnung(id);
    const bar = await bank.createCashInvoiceEntry(actor, { invoiceId: original.id, date: "2026-09-11", amount: 6_000 }, heute);
    await rechnungen.cancelInvoice(actor, original.id, "2026-09-15");
    const ersatz = await rechnung(id, original.id);
    expect(await rechnungen.rechnungZahlungen(ersatz.id)).toMatchObject([{ id: bar.id }]);
    expect(await (await get(id)).json()).toMatchObject({ data: [{ id: bar.id, invoiceId: original.id, amount: 6_000 }], total: 1 });
  }, 30_000);
});
