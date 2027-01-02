import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Storno einer festgeschriebenen Auftragsbestätigung (#4707): ganzer Auftrag oder offener Rest */
describe.skipIf(!testDatabaseUrl)("Storno einer Auftragsbestätigung (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-05";
  let contactId: string;
  const monitor = { description: "Monitor", quantity: 10_000, unit: "Stk." as const, unitPrice: 25_000, taxRate: 1900 as const };
  const server = { ...monitor, description: "Server", quantity: 1_000 };

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate delivery_notes, delivery_note_drafts, order_confirmations, quote_choices, quote_lines, quotes,
      quote_number_counters, invoices, invoice_number_counters, journal_lines, journal_entries, contact_versions, contacts, company,
      order_confirmation_number_counters, delivery_note_number_counters cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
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
  });

  async function bestaetigen(extra: Record<string, unknown>) {
    const input = rechnungen.orderConfirmationInputSchema.parse({ issueDate: "2026-10-02", ...extra });
    return (await rechnungen.createOrderConfirmation(actor, input, heute, { id: crypto.randomUUID() })).confirmation;
  }
  const bestaetigung = () => bestaetigen({ contactId, lines: [monitor] });

  async function angebot(lines: Record<string, unknown>[] = [monitor]) {
    const draft = await rechnungen.createQuoteDraft(actor, {
      contactId,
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

  const entwurf = async (id: string, quantity: number) =>
    (await rechnungen.createDeliveryNoteDraft(actor, id, heute, { lines: [{ position: 1, quantity }] })).id;
  async function liefern(id: string, quantity: number) {
    const note = await entwurf(id, quantity);
    await rechnungen.finalizeDeliveryNote(actor, note);
    return note;
  }
  async function korrigieren(noteId: string, quantity: number) {
    const { id } = await rechnungen.correctDeliveryNote(actor, noteId, heute);
    await rechnungen.updateDeliveryNoteDraft(actor, id, { issueDate: heute, deliveryDate: heute, note: "", lines: [{ position: 1, quantity }] });
    await rechnungen.finalizeDeliveryNote(actor, id);
    return id;
  }
  const stornieren = (id: string, reason = "") => rechnungen.cancelOrderConfirmation(actor, { id, reason }, heute);
  const stand = async (id: string) => (await rechnungen.deliveryStatusByConfirmation([id])).get(id);
  const offen = async (id: string) => (await rechnungen.confirmationDeliveryState(id))!.lines.map((line) => line.open);
  const mengen = async (invoiceId: string) =>
    (await sql`select quantity from invoice_lines where invoice_id = ${invoiceId}`).map((line) => Number(line.quantity));

  it("storniert nach 6 von 10 den Rest und lässt Beleg und PDF unverändert", async () => {
    const { id } = await bestaetigung();
    await liefern(id, 6_000);
    const beleg = () => sql`select to_jsonb(c) as row from order_confirmations c where id = ${id}`;
    const vorher = await beleg();
    expect(await stornieren(id, "  vom Kunden abbestellt ")).toEqual({ date: heute });
    expect(await stand(id)).toBe("restCancelled");
    expect(await offen(id)).toEqual([0]);
    expect((await rechnungen.confirmationDeliveryState(id))!.cancelled).toEqual({ date: heute, reason: "vom Kunden abbestellt" });
    expect(await beleg()).toEqual(vorher);
  });

  it("storniert ohne Lieferung den ganzen Auftrag, aber nur einmal", async () => {
    const { id } = await bestaetigung();
    await stornieren(id);
    expect(await stand(id)).toBe("cancelled");
    await expect(stornieren(id)).rejects.toThrow("ist schon storniert");
    await expect(rechnungen.confirmationToInvoice(actor, id, heute)).rejects.toThrow();
  });

  it("gleichzeitig zweimal storniert gibt es ein Storno", async () => {
    const { id } = await bestaetigung();
    const ergebnisse = await Promise.allSettled([stornieren(id), stornieren(id)]);
    expect(ergebnisse.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("lehnt ab, wenn alles geliefert ist oder ein Lieferscheinentwurf offen ist", async () => {
    const ganz = await bestaetigung();
    await liefern(ganz.id, 10_000);
    await expect(stornieren(ganz.id)).rejects.toThrow("ganz geliefert");
    const mitEntwurf = await bestaetigung();
    const note = await entwurf(mitEntwurf.id, 1_000);
    await expect(stornieren(mitEntwurf.id)).rejects.toThrow("Lieferscheinentwurf");
    await rechnungen.deleteDeliveryNoteDraft(actor, note);
    await stornieren(mitEntwurf.id);
  });

  it("sperrt neue Lieferscheine, bestehende bleiben korrigierbar und stornierbar", async () => {
    const { id } = await bestaetigung();
    const note = await liefern(id, 6_000);
    // Ein offener Korrekturentwurf ändert nur eine bestehende Lieferung und sperrt das Storno nicht
    const { id: korrektur } = await rechnungen.correctDeliveryNote(actor, note, heute);
    await stornieren(id);
    await expect(entwurf(id, 1_000)).rejects.toThrow("storniert");
    await rechnungen.finalizeDeliveryNote(actor, korrektur);
    const kleiner = await korrigieren(korrektur, 4_000);
    expect(await stand(id)).toBe("restCancelled");
    await rechnungen.cancelDeliveryNote(actor, kleiner, heute);
    expect(await stand(id)).toBe("cancelled");
  });

  it("berechnet danach nur Geliefertes, das noch nicht berechnet ist", async () => {
    const { id } = await bestaetigung();
    const note = await liefern(id, 6_000);
    await rechnungen.confirmationToInvoice(actor, id, heute, { quantities: [{ position: 1, quantity: 2_000 }] });
    await stornieren(id);
    await expect(rechnungen.confirmationToInvoice(actor, id, heute, { quantities: [{ position: 1, quantity: 5_000 }] })).rejects.toThrow();
    expect(await mengen((await rechnungen.confirmationToInvoice(actor, id, heute)).id)).toEqual([4_000]);
    await expect(rechnungen.confirmationToInvoice(actor, id, heute)).rejects.toThrow();
    // Eine kleinere Korrektur danach macht keine Rechnung ungültig
    await korrigieren(note, 5_000);
    await expect(rechnungen.confirmationToInvoice(actor, id, heute)).rejects.toThrow();
  });

  it("berechnet feste Rabatte nur für das Gelieferte", async () => {
    const { id } = await bestaetigen({
      contactId,
      lines: [{ ...monitor, discount: { kind: "betrag", value: 10_000 } }],
      discount: { kind: "betrag", value: 5_000 },
    });
    await liefern(id, 6_000);
    await stornieren(id);
    const invoice = await rechnungen.confirmationToInvoice(actor, id, heute);
    const [zeile] = await sql`select discount_amount from invoice_lines where invoice_id = ${invoice.id}`;
    expect([Number(zeile!.discount_amount), invoice.discountAmount]).toEqual([6_000, 3_000]);
  });

  it("gibt die stornierte Menge am Angebot frei, sie lässt sich neu bestätigen", async () => {
    const quote = await angebot();
    const { id } = await bestaetigen({ quoteId: quote.id });
    await liefern(id, 6_000);
    const bestaetigt = async () => (await rechnungen.confirmationQuotePreview(quote.id)).lines.map((line) => line.confirmed);
    expect(await bestaetigt()).toEqual([10_000]);
    await stornieren(id);
    expect(await bestaetigt()).toEqual([6_000]);
    await bestaetigen({ quoteId: quote.id, lines: [{ position: 1, quantity: 4_000 }] });
    expect(await bestaetigt()).toEqual([10_000]);
    expect((await sql`select decision from quotes where id = ${quote.id}`)[0]!.decision).toBe("angenommen");
  });

  it("rechnet eine neue Bestätigung ab, auch wenn sie an einer stornierten Position mehr als angeboten umfasst", async () => {
    const quote = await angebot([server, monitor]);
    const { id } = await bestaetigen({ quoteId: quote.id });
    await liefern(id, 1_000);
    await rechnungen.confirmationToInvoice(actor, id, heute, { scope: "geliefert" });
    await stornieren(id);
    const neu = await bestaetigen({ quoteId: quote.id, lines: [{ position: 2, quantity: 12_000 }] });
    expect(await mengen((await rechnungen.confirmationToInvoice(actor, neu.id, heute)).id)).toEqual([12_000]);
  });

  it("zählt am Angebot auch als bestätigt, was vor dem Storno ohne Lieferschein berechnet ist", async () => {
    const quote = await angebot();
    const { id } = await bestaetigen({ quoteId: quote.id });
    await rechnungen.confirmationToInvoice(actor, id, heute, { quantities: [{ position: 1, quantity: 6_000 }] });
    await stornieren(id);
    expect((await rechnungen.confirmationQuotePreview(quote.id)).lines.map((line) => line.confirmed)).toEqual([6_000]);
    const neu = await bestaetigen({ quoteId: quote.id, lines: [{ position: 1, quantity: 4_000 }] });
    expect(await mengen((await rechnungen.confirmationToInvoice(actor, neu.id, heute)).id)).toEqual([4_000]);
  });

  it("rechnet Geliefertes der stornierten ab, auch wenn die neue Bestätigung zuerst berechnet ist", async () => {
    const quote = await angebot([server, monitor]);
    const { id } = await bestaetigen({ quoteId: quote.id });
    await liefern(id, 1_000);
    await stornieren(id);
    const neu = await bestaetigen({ quoteId: quote.id, lines: [{ position: 2, quantity: 12_000 }] });
    await rechnungen.finalizeInvoice(actor, (await rechnungen.confirmationToInvoice(actor, neu.id, heute)).id, kleinunternehmerStand);
    const geliefert = await rechnungen.confirmationToInvoice(actor, id, heute);
    expect(await mengen(geliefert.id)).toEqual([1_000]);
    expect((await rechnungen.finalizeInvoice(actor, geliefert.id, kleinunternehmerStand)).number).toBeTruthy();
  });

  it.each([
    { fall: "ohne Lieferschein berechnet", berechnet: true },
    { fall: "weder geliefert noch berechnet", berechnet: false },
  ])("andere Variante, die stornierte ist $fall: bestätigt $berechnet", async ({ berechnet }) => {
    const quote = await angebot([monitor, { ...monitor, description: "Monitor groß", unitPrice: 30_000, kind: "alternative" }]);
    const { id } = await bestaetigen({ quoteId: quote.id });
    if (berechnet) await rechnungen.confirmationToInvoice(actor, id, heute);
    await stornieren(id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", [2]);
    const { lines } = await rechnungen.confirmationQuotePreview(quote.id);
    expect(lines.map((line) => [line.quotePosition, line.confirmed, line.otherVariant])).toEqual([[2, 0, berechnet]]);
  });

  it("gewährt einen festen Positionsrabatt über Bestätigung und Lieferscheine zusammen nur einmal", async () => {
    const rabatte = async (invoiceId: string) =>
      (await sql`select discount_amount from invoice_lines where invoice_id = ${invoiceId} order by position`).map((line) => Number(line.discount_amount ?? 0));
    const { id } = await bestaetigen({ contactId, lines: [{ ...monitor, discount: { kind: "betrag", value: 10_000 } }] });
    await liefern(id, 4_000);
    const teil = await rechnungen.confirmationToInvoice(actor, id, heute, { scope: "geliefert" });
    await rechnungen.finalizeInvoice(actor, teil.id, kleinunternehmerStand);
    // Mehr geliefert als bestätigt: Den Rest des Rabatts bekommt der erste Lieferschein, der nächste keinen mehr
    const noten = [await liefern(id, 10_000), await liefern(id, 10_000)];
    const entwurfMitBeiden = await rechnungen.deliveryNotesToInvoice(actor, noten, heute);
    expect([await rabatte(teil.id), await rabatte(entwurfMitBeiden.id)]).toEqual([[4_000], [6_000, 0]]);
    // Auch ein Entwurf zählt
    expect(await rabatte((await rechnungen.deliveryNotesToInvoice(actor, [await liefern(id, 10_000)], heute)).id)).toEqual([0]);
  });

  it("ein Entwurf, der neben dem Storno entstand, lässt sich nicht festschreiben", async () => {
    const { id } = await bestaetigung();
    const note = await entwurf(id, 1_000);
    // Wie gleichzeitig: Der Entwurf war beim Prüfen des Stornos noch nicht sichtbar
    await sql`insert into order_confirmation_cancellations (order_confirmation_id, date) values (${id}, ${heute})`;
    await expect(rechnungen.finalizeDeliveryNote(actor, note)).rejects.toThrow("storniert");
  });

  it("der Rahmen eines Rechnungsentwurfs nennt nach dem Storno nur das Gelieferte", async () => {
    const { id } = await bestaetigung();
    await liefern(id, 6_000);
    const invoice = await rechnungen.confirmationToInvoice(actor, id, heute);
    await stornieren(id);
    expect(await rechnungen.confirmationFrame(invoice.id)).toEqual([{ position: 1, unit: "Stk.", confirmed: 6_000, others: 0, cancelled: true }]);
  });

  it.each(["haben.auftragsbestaetigung-rechnung", "haben.lieferscheine"])("das Storno wartet auf die Sperre %s", async (name) => {
    const { id } = await bestaetigung();
    let storno: Promise<unknown> = Promise.resolve();
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${name}))`;
      storno = stornieren(id);
      // pg_locks gilt für den ganzen Server; parallele Testdateien warten in ihren eigenen Datenbanken
      const wartet = () => tx`select 1 from pg_locks where locktype = 'advisory' and not granted
        and database = (select oid from pg_database where datname = current_database())`;
      await expect.poll(async () => (await wartet()).length, { timeout: 4_000 }).toBe(1);
    });
    await storno;
  });

  it("lässt sich in der Datenbank weder ändern noch löschen und steht im Audit-Log", async () => {
    const { id } = await bestaetigung();
    await stornieren(id, "Irrtum");
    await expect(sql`update order_confirmation_cancellations set reason = 'anders'`).rejects.toThrow();
    await expect(sql`delete from order_confirmation_cancellations`).rejects.toThrow();
    await expect(sql`truncate order_confirmation_cancellations`).rejects.toThrow();
    const log = await sql`select actor, action from audit_log where table_name = 'order_confirmation_cancellations' order by id desc limit 1`;
    expect(log).toMatchObject([{ actor, action: "INSERT" }]);
  });
});
