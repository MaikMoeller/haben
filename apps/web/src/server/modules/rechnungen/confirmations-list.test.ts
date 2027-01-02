import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Liste der Auftragsbestätigungen nach Lieferstand und nach „Zu berechnen“ */
describe.skipIf(!testDatabaseUrl)("Liste der Auftragsbestätigungen (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-05";
  const lines = [{ description: "Messgerät MX-200", quantity: 4_000, unit: "Stk." as const, unitPrice: 12_000, taxRate: 1900 as const }];

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate delivery_notes, delivery_note_drafts, order_confirmations, quote_choices, quote_lines, quotes,
      quote_number_counters, invoices, invoice_number_counters, journal_lines, journal_entries, contact_versions, contacts, company, order_confirmation_number_counters, delivery_note_number_counters cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
  });

  async function kontakt(name: string) {
    const { createContact } = await import("../stammdaten/contacts.ts");
    const adresse = { strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    return (await createContact(actor, { kundennummer: "", name, ...adresse, email: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
  }

  async function bestaetigung(name = "Nordwerk Software GmbH", contactId?: string) {
    const { createOrderConfirmation, directConfirmationSchema } = await import("./order-confirmations.ts");
    const input = directConfirmationSchema.parse({ contactId: contactId ?? (await kontakt(name)), issueDate: "2026-10-02", lines });
    return (await createOrderConfirmation(actor, input, heute, { id: crypto.randomUUID() })).confirmation;
  }

  async function liefern(confirmationId: string, quantity: number) {
    const { id } = await rechnungen.createDeliveryNoteDraft(actor, confirmationId, heute, { lines: [{ position: 1, quantity }] });
    await rechnungen.finalizeDeliveryNote(actor, id);
  }

  const berechnen = (id: string, quantity: number) => rechnungen.confirmationToInvoice(actor, id, heute, { quantities: [{ position: 1, quantity }] });
  const festschreiben = (id: string) => rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
  const zuBerechnen = async (filter: Partial<Parameters<typeof rechnungen.listConfirmationsWithDelivery>[0]> = {}) => {
    const { data, total } = await rechnungen.listConfirmationsWithDelivery({ status: "berechnen", limit: 50, offset: 0, ...filter });
    return [data.map((row) => row.id), total];
  };

  it("filtert Auftragsbestätigungen nach Lieferstand und Belegdatum, auch über Seiten", async () => {
    const [offen, teil, voll] = [await bestaetigung("Nordwerk Software GmbH"), await bestaetigung("Rheinpixel GmbH"), await bestaetigung("Alsterdruck KG")];
    await liefern(voll.id, 4_000);
    await liefern(teil.id, 1_000);

    const seite = async (filter: Partial<Parameters<typeof rechnungen.listConfirmationsWithDelivery>[0]>) => {
      const { data, total } = await rechnungen.listConfirmationsWithDelivery({ limit: 50, offset: 0, ...filter });
      return [data.map((row) => [row.id, row.delivery]), total];
    };
    expect(await seite({})).toEqual([
      [
        [voll.id, "complete"],
        [teil.id, "partial"],
        [offen.id, "none"],
      ],
      3,
    ]);
    expect(await seite({ status: "offen" })).toEqual([
      [
        [teil.id, "partial"],
        [offen.id, "none"],
      ],
      2,
    ]);
    // Die Zahl gilt für alle Treffer, auch wenn die Seite nur einen zeigt
    expect(await seite({ status: "offen", limit: 1, offset: 1 })).toEqual([[[offen.id, "none"]], 2]);
    expect(await seite({ status: "geliefert", von: "2026-10-02", bis: "2026-10-02" })).toEqual([[[voll.id, "complete"]], 1]);
    expect(await seite({ status: "geliefert", search: "nordwerk" })).toEqual([[], 0]);
    expect(await seite({ von: "2026-10-03" })).toEqual([[], 0]);
    expect(await seite({ bis: "2026-10-01", status: "offen" })).toEqual([[], 0]);
  });

  it("„Zu berechnen“ zeigt Geliefertes, das auf keiner Rechnung und keinem Entwurf steht, auch über Seiten", async () => {
    await bestaetigung();
    const [geliefert, teilweise, ganz, entwurf] = [await bestaetigung(), await bestaetigung("Rheinpixel GmbH"), await bestaetigung(), await bestaetigung()];
    for (const { id } of [geliefert, ganz, entwurf]) await liefern(id, 4_000);
    await liefern(teilweise.id, 3_000);
    await festschreiben((await berechnen(teilweise.id, 2_000)).id);
    await festschreiben((await berechnen(ganz.id, 4_000)).id);
    await berechnen(entwurf.id, 4_000);

    expect(await zuBerechnen()).toEqual([[teilweise.id, geliefert.id], 2]);
    expect(await zuBerechnen({ limit: 1, offset: 1 })).toEqual([[geliefert.id], 2]);
    expect(await zuBerechnen({ search: "rheinpixel" })).toEqual([[teilweise.id], 1]);
    // Das Gelieferte ist berechnet; der bestätigte Rest zählt erst mit der nächsten Lieferung
    await berechnen(teilweise.id, 1_000);
    expect(await zuBerechnen()).toEqual([[geliefert.id], 1]);
  });

  it("mehr geliefert als bestätigt bleibt nicht „Zu berechnen“, wenn das Bestätigte berechnet ist", async () => {
    const { id } = await bestaetigung();
    await liefern(id, 5_000);
    expect(await zuBerechnen()).toEqual([[id], 1]);
    await berechnen(id, 4_000);
    expect(await zuBerechnen()).toEqual([[], 0]);
  });

  it("nach Storno der Rechnung und nach einer Korrektur der Menge ist wieder etwas zu berechnen", async () => {
    const { draftInputOf } = await import("./external-reference.ts");
    const [storniert, korrigiert] = [await bestaetigung(), await bestaetigung()];
    const ids: string[] = [];
    for (const { id } of [storniert, korrigiert]) {
      await liefern(id, 4_000);
      ids.push((await festschreiben((await berechnen(id, 4_000)).id)).id);
    }
    expect(await zuBerechnen()).toEqual([[], 0]);
    await rechnungen.cancelInvoice(actor, ids[0]!, heute);
    expect(await zuBerechnen()).toEqual([[storniert.id], 1]);

    const korrektur = await rechnungen.createCorrection(actor, ids[1]!, heute);
    const { invoice, lines: rows } = (await rechnungen.getInvoice(korrektur.id))!;
    const input = draftInputOf(invoice, rows);
    await rechnungen.updateDraft(actor, korrektur.id, { ...input, lines: [{ ...input.lines[0]!, quantity: 1_000 }] });
    expect(await zuBerechnen()).toEqual([[storniert.id], 1]);
    await festschreiben(korrektur.id);
    expect(await zuBerechnen()).toEqual([[korrigiert.id, storniert.id], 2]);
  });

  it("eine Sammelrechnung über Lieferscheine zählt für jede ihrer Bestätigungen", async () => {
    const kunde = await kontakt("Nordwerk Software GmbH");
    const [erste, zweite] = [await bestaetigung("", kunde), await bestaetigung("", kunde)];
    await liefern(erste.id, 4_000);
    await liefern(zweite.id, 4_000);
    expect(await zuBerechnen()).toEqual([[zweite.id, erste.id], 2]);
    const { deliveryNotesToInvoice } = await import("./delivery-notes-invoice.ts");
    const notes = await sql`select id from delivery_notes`;
    await deliveryNotesToInvoice(
      actor,
      notes.map((note) => note.id as string),
      heute,
    );
    expect(await zuBerechnen()).toEqual([[], 0]);
  });

  async function angenommen() {
    const draft = await rechnungen.createQuoteDraft(actor, {
      contactId: await kontakt("Nordwerk Software GmbH"),
      issueDate: "2026-10-01",
      validUntil: "2026-10-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
    } as never);
    const quote = await rechnungen.finalizeQuote(actor, draft.id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen");
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    return quote;
  }

  async function ausAngebot(quoteId: string) {
    const { confirmation } = await rechnungen.createOrderConfirmation(actor, { quoteId }, "2026-10-02", { id: crypto.randomUUID() });
    await liefern(confirmation.id, 4_000);
    return confirmation;
  }

  it("wird das Angebot am Angebot abgerechnet, fehlt seine Bestätigung", async () => {
    const quote = await angenommen();
    const { id } = await ausAngebot(quote.id);
    expect(await zuBerechnen()).toEqual([[id], 1]);
    await rechnungen.quoteToInvoice(actor, quote.id, heute);
    expect(await zuBerechnen()).toEqual([[], 0]);
  });

  it("wird eine Fassung der Bestätigung abgerechnet, fehlt die andere", async () => {
    const quote = await angenommen();
    const [alt, neu] = [await ausAngebot(quote.id), await ausAngebot(quote.id)];
    expect(await zuBerechnen()).toEqual([[neu.id, alt.id], 2]);
    await berechnen(alt.id, 1_000);
    expect(await zuBerechnen()).toEqual([[alt.id], 1]);
  });

  it("ohne Lieferscheine zählt die bestätigte Menge", async () => {
    const [offen, berechnet] = [await bestaetigung(), await bestaetigung()];
    await berechnen(berechnet.id, 4_000);
    expect(await zuBerechnen()).toEqual([[], 0]);
    expect(await zuBerechnen({ nurGeliefertes: false })).toEqual([[offen.id], 1]);
  });
});
