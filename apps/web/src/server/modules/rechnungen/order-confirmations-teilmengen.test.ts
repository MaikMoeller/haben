import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Auftragsbestätigung aus dem Angebot mit ausgewählten Positionen und Teilmengen (#3182) */
describe.skipIf(!testDatabaseUrl)("Teilmengen in der Auftragsbestätigung (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-05";
  let contactId: string;

  const lizenz = { description: "Softwarelizenz", quantity: 20_000, unit: "Stk." as const, unitPrice: 12_000, taxRate: 1900 as const };
  const einrichtung = { description: "Einrichtung", quantity: 8_000, unit: "Std." as const, unitPrice: 9_500, taxRate: 1900 as const };

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    confirmations = await import("./order-confirmations.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate delivery_notes, delivery_note_drafts, order_confirmations, quote_choices, quote_lines, quotes,
      quote_number_counters, invoices, invoice_number_counters, journal_lines, journal_entries, contact_versions, contacts, text_blocks, letterhead_profiles,
      company, order_confirmation_number_counters, delivery_note_number_counters cascade`;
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

  async function angebot(lines: Record<string, unknown>[] = [lizenz, einrichtung], extra: Record<string, unknown> = {}, choices?: number[]) {
    const draft = await rechnungen.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-10-01",
      validUntil: "2026-10-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
      ...extra,
    } as never);
    const quote = await rechnungen.finalizeQuote(actor, draft.id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", choices);
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    return quote;
  }

  // Wie die Server Function: erst das Schema, dann das Modul
  async function bestaetigen(quoteId: string, extra: Record<string, unknown> = {}) {
    const input = confirmations.orderConfirmationInputSchema.parse({ quoteId, issueDate: "2026-10-02", ...extra });
    return (await confirmations.createOrderConfirmation(actor, input, heute, { id: crypto.randomUUID() })).confirmation;
  }

  const dokument = async (id: string) => (await sql`select document from order_confirmations where id = ${id}`)[0]!.document;
  const zeilen = async (id: string) =>
    (await dokument(id)).lines.map((l: Record<string, unknown>) => [l.position, l.quotePosition, l.description, l.quantity, l.net]);

  it("5 und 15 von 20 Lizenzen mit eigenen Bestellnummern; die Beträge folgen den Mengen", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }], buyerOrderReference: "PO-1" });
    const zweite = await bestaetigen(quote.id, {
      lines: [
        { position: 1, quantity: 15_000 },
        { position: 2, quantity: 8_000 },
      ],
      buyerOrderReference: "PO-2",
    });
    expect(erste).toMatchObject({ net: 60_000, gross: 71_400 });
    expect(zweite).toMatchObject({ net: 256_000 });
    expect(await zeilen(erste.id)).toEqual([[1, 1, "Softwarelizenz", 5_000, 60_000]]);
    expect(await zeilen(zweite.id)).toEqual([
      [1, 1, "Softwarelizenz", 15_000, 180_000],
      [2, 2, "Einrichtung", 8_000, 76_000],
    ]);
    expect((await dokument(erste.id)).references).toEqual({ buyerOrder: "PO-1" });
    expect((await dokument(zweite.id)).references).toEqual({ buyerOrder: "PO-2" });
  });

  it("ohne lines alle Positionen in voller Menge, mit der Bestellnummer des Angebots", async () => {
    const quote = await angebot(undefined, { buyerOrderReference: "PO-ANGEBOT" });
    const confirmation = await bestaetigen(quote.id);
    expect(await zeilen(confirmation.id)).toEqual([
      [1, 1, "Softwarelizenz", 20_000, 240_000],
      [2, 2, "Einrichtung", 8_000, 76_000],
    ]);
    expect((await dokument(confirmation.id)).references).toEqual({ buyerOrder: "PO-ANGEBOT" });
  });

  it("eine abgewählte Position gibt ihre Überschrift weiter", async () => {
    const quote = await angebot([{ ...einrichtung, heading: "Leistungen" }, lizenz]);
    const confirmation = await bestaetigen(quote.id, { lines: [{ position: 2, quantity: 1_000 }] });
    expect((await dokument(confirmation.id)).lines).toMatchObject([{ position: 1, quotePosition: 2, heading: "Leistungen" }]);
  });

  it("weist unbekannte, doppelte und leere Positionen ab", async () => {
    const quote = await angebot();
    await expect(bestaetigen(quote.id, { lines: [{ position: 3, quantity: 1_000 }] })).rejects.toThrow("Position 3 gehört nicht zum angenommenen Angebot.");
    await expect(
      bestaetigen(quote.id, {
        lines: [
          { position: 1, quantity: 1_000 },
          { position: 1, quantity: 2_000 },
        ],
      }),
    ).rejects.toThrow("Position 1 steht zweimal");
    await expect(bestaetigen(quote.id, { lines: [] })).rejects.toThrow();
    await expect(bestaetigen(quote.id, { lines: [{ position: 1, quantity: 0 }] })).rejects.toThrow();
  });

  it("eine nicht gewählte optionale Position lässt sich nicht bestätigen", async () => {
    const quote = await angebot([lizenz, { ...einrichtung, kind: "optional" }]);
    await expect(bestaetigen(quote.id, { lines: [{ position: 2, quantity: 1_000 }] })).rejects.toThrow("Position 2 gehört nicht");
  });

  it("fester Positionsrabatt nur mit der ganzen Menge, fester Gesamtrabatt nur mit dem ganzen Auftrag", async () => {
    const quote = await angebot([{ ...lizenz, discount: { kind: "betrag", value: 1_000 } }, einrichtung]);
    await expect(bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] })).rejects.toThrow("Position 1 hat einen festen Rabatt");
    await expect(bestaetigen(quote.id, { lines: [{ position: 1, quantity: 20_000 }] })).resolves.toBeDefined();

    const gesamt = await angebot(undefined, { discount: { kind: "betrag", value: 1_000 } });
    await expect(bestaetigen(gesamt.id, { lines: [{ position: 1, quantity: 20_000 }] })).rejects.toThrow("festen Gesamtrabatt");
    await expect(
      bestaetigen(gesamt.id, {
        lines: [
          { position: 1, quantity: 20_000 },
          { position: 2, quantity: 8_000 },
        ],
      }),
    ).resolves.toBeDefined();
  });

  it("Zahlungsplan in der Teilbestätigung nur mit Prozentsätzen, feste Beträge gelten für den ganzen Auftrag", async () => {
    const plan = (share: Record<string, unknown>) => ({
      paymentPlanInConfirmation: true,
      paymentPlan: [
        { label: "Anzahlung", share, due: "Auftrag" },
        { label: "Schluss", share: { kind: "rest" }, due: "Abnahme" },
      ],
    });
    const teil = { lines: [{ position: 1, quantity: 5_000 }] };
    const prozent = await angebot(undefined, plan({ kind: "prozent", value: 3000 }));
    expect((await dokument((await bestaetigen(prozent.id, teil)).id)).paymentPlan).toHaveLength(2);
    const betrag = await angebot(undefined, plan({ kind: "betrag", value: 100_000 }));
    expect((await dokument((await bestaetigen(betrag.id, teil)).id)).paymentPlan).toBeUndefined();
    expect((await dokument((await bestaetigen(betrag.id)).id)).paymentPlan).toHaveLength(2);
  });

  it("nennt je Position die schon bestätigte Menge", async () => {
    const quote = await angebot();
    await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 3_000 }] });
    const preview = await confirmations.confirmationQuotePreview(quote.id);
    expect(preview.lines.map((l) => [l.quotePosition, l.quantity, l.confirmed])).toEqual([
      [1, 20_000, 8_000],
      [2, 8_000, 0],
    ]);
  });

  it("zählt Bestätigungen von vor #3182 über Bezeichnung, Einheit und Preis mit", async () => {
    const quote = await angebot();
    const alt = await bestaetigen(quote.id);
    // Wie vor #3182 gespeichert: Zeilen ohne quotePosition
    const document = await dokument(alt.id);
    const lines = document.lines.map(({ quotePosition: _, ...line }: { quotePosition?: number }) => line);
    await sql`insert into order_confirmations (number, number_year, number_counter, issue_date, contact_id, quote_id, document, pdf_sha256)
      select 'AB-ALT', number_year, 999, issue_date, contact_id, quote_id, ${JSON.stringify({ ...document, lines })}::text::jsonb, pdf_sha256
      from order_confirmations where id = ${alt.id}`;
    const preview = await confirmations.confirmationQuotePreview(quote.id);
    expect(preview.lines.map((l) => l.confirmed)).toEqual([40_000, 16_000]);
  });

  it("Lieferschein und Rechnung übernehmen die Teilmenge; beide Teilbestätigungen lassen sich abrechnen", async () => {
    const { createDeliveryNoteDraft } = await import("./delivery-notes.ts");
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const { id } = await createDeliveryNoteDraft(actor, erste.id, heute);
    const [note] = await sql`select lines from delivery_note_drafts where id = ${id}`;
    expect(note!.lines).toEqual([{ position: 1, quantity: 5_000 }]);

    const a = await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    await rechnungen.finalizeInvoice(actor, a.id, kleinunternehmerStand);
    expect(await rechnungen.quoteBilledProblem(quote.id, undefined, zweite.id)).toBeNull();
    const b = await rechnungen.confirmationToInvoice(actor, zweite.id, heute);
    await rechnungen.finalizeInvoice(actor, b.id, kleinunternehmerStand);
    const rows = await sql`select quantity, net from invoice_lines where invoice_id in (${a.id}, ${b.id}) order by quantity`;
    expect(rows.map((r) => [r.quantity, Number(r.net)])).toEqual([
      [5_000, 60_000],
      [15_000, 180_000],
    ]);
    // Am Angebot selbst bleibt es gesperrt
    await expect(rechnungen.quoteToInvoice(actor, quote.id, heute)).rejects.toThrow("an der Auftragsbestätigung");
  });

  it("zusammen mehr als angeboten: nur eine der Bestätigungen wird abgerechnet", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 16_000 }] });
    const entwurf = await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    await rechnungen.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    await expect(rechnungen.confirmationToInvoice(actor, zweite.id, heute)).rejects.toThrow(`Zur Auftragsbestätigung ${erste.number} gibt es schon`);
  });

  it("gleichzeitig angelegte Entwürfe werden beim Festschreiben noch einmal geprüft", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const dritte = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const a = await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    const b = await rechnungen.confirmationToInvoice(actor, zweite.id, heute);
    await rechnungen.finalizeInvoice(actor, a.id, kleinunternehmerStand);
    await rechnungen.finalizeInvoice(actor, b.id, kleinunternehmerStand);
    await expect(rechnungen.confirmationToInvoice(actor, dritte.id, heute)).rejects.toThrow("gibt es schon Rechnung");
  });

  it("zu einer Bestätigung mehr berechnet als bestätigt: die berechnete Menge zählt", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const spaeter = await rechnungen.confirmationToInvoice(actor, zweite.id, heute);
    const alles = await rechnungen.confirmationToInvoice(actor, erste.id, heute, { quantities: [{ position: 1, quantity: 20_000 }] });
    await rechnungen.finalizeInvoice(actor, alles.id, kleinunternehmerStand);
    await expect(rechnungen.finalizeInvoice(actor, spaeter.id, kleinunternehmerStand)).rejects.toThrow(`schon über die Auftragsbestätigung ${erste.number}`);
    await sql`delete from invoices where id = ${spaeter.id}`;
    await expect(rechnungen.confirmationToInvoice(actor, zweite.id, heute)).rejects.toThrow("gibt es schon Rechnung");
  });

  it("die eigene Rechnung zählt mit, wenn sie mehr berechnet als bestätigt", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const a = await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    await rechnungen.finalizeInvoice(actor, a.id, kleinunternehmerStand);
    const zuViel = await rechnungen.confirmationToInvoice(actor, zweite.id, heute, { quantities: [{ position: 1, quantity: 20_000 }] });
    await expect(rechnungen.finalizeInvoice(actor, zuViel.id, kleinunternehmerStand)).rejects.toThrow(`schon über die Auftragsbestätigung ${erste.number}`);
  });

  it("nach einem Storno wird beim Festschreiben der Ersatzrechnung noch einmal geprüft", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 16_000 }] });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const a = await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    await rechnungen.finalizeInvoice(actor, a.id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, a.id, heute);
    const b = await rechnungen.confirmationToInvoice(actor, zweite.id, heute);
    await rechnungen.finalizeInvoice(actor, b.id, kleinunternehmerStand);
    const ersatz = await rechnungen.copyInvoice(actor, a.id, heute, { replacement: true });
    await expect(rechnungen.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand)).rejects.toThrow(`schon über die Auftragsbestätigung ${zweite.number}`);
  });

  it("ordnet ältere Bestätigungen auch über die Menge zu, sonst sperrten zwei gleichnamige Alternativen nicht", async () => {
    const quote = await angebot(
      [
        { ...einrichtung, quantity: 10_000 },
        { ...einrichtung, quantity: 5_000, kind: "alternative" },
      ],
      {},
      [2],
    );
    const ohnePosition = async (number: string, from: string, counter: number) => {
      const document = await dokument(from);
      const lines = document.lines.map(({ quotePosition: _, ...line }: { quotePosition?: number }) => line);
      const [row] = await sql`insert into order_confirmations (number, number_year, number_counter, issue_date, contact_id, quote_id, document, pdf_sha256)
        select ${number}, number_year, ${counter}, issue_date, contact_id, quote_id, ${JSON.stringify({ ...document, lines })}::text::jsonb, pdf_sha256
        from order_confirmations where id = ${from} returning id`;
      return row!.id as string;
    };
    const neu = await bestaetigen(quote.id);
    const erste = await ohnePosition("AB-ALT-1", neu.id, 901);
    const zweite = await ohnePosition("AB-ALT-2", neu.id, 902);
    const preview = await confirmations.confirmationQuotePreview(quote.id);
    expect(preview.lines.map((l) => [l.quotePosition, l.confirmed])).toEqual([[2, 15_000]]);
    await rechnungen.confirmationToInvoice(actor, erste, heute);
    await expect(rechnungen.confirmationToInvoice(actor, zweite, heute)).rejects.toThrow("gibt es schon einen Rechnungsentwurf");
  });

  it("meldet, wenn schon eine andere Variante der Position bestätigt ist", async () => {
    const quote = await angebot([lizenz, { ...lizenz, description: "Softwarelizenz Plus", kind: "alternative" }]);
    await bestaetigen(quote.id);
    expect((await confirmations.confirmationQuotePreview(quote.id)).lines.map((l) => l.otherVariant)).toEqual([false]);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", [2]);
    expect((await confirmations.confirmationQuotePreview(quote.id)).lines.map((l) => l.otherVariant)).toEqual([true]);
  });

  it("ordnet eine ältere Bestätigung der festen Position zu, nicht der gleichlautenden optionalen davor", async () => {
    const quote = await angebot([
      { ...einrichtung, heading: "Keller", kind: "optional" },
      { ...einrichtung, heading: "Bad" },
    ]);
    const alt = await bestaetigen(quote.id);
    const document = await dokument(alt.id);
    const lines = document.lines.map(({ quotePosition: _, ...line }: { quotePosition?: number }) => line);
    const [row] = await sql`insert into order_confirmations (number, number_year, number_counter, issue_date, contact_id, quote_id, document, pdf_sha256)
      select 'AB-ALT', number_year, 999, issue_date, contact_id, quote_id, ${JSON.stringify({ ...document, lines })}::text::jsonb, pdf_sha256
      from order_confirmations where id = ${alt.id} returning id`;
    // Angezeigt wird sie an der festen Position, nicht an der gleichlautenden optionalen
    expect((await confirmations.confirmationQuotePreview(quote.id)).lines.map((l) => l.confirmed)).toEqual([16_000]);
    const neu = await bestaetigen(quote.id, { lines: [{ position: 2, quantity: 8_000 }] });
    await rechnungen.confirmationToInvoice(actor, row!.id as string, heute);
    await expect(rechnungen.confirmationToInvoice(actor, neu.id, heute)).rejects.toThrow("gibt es schon");
  });

  /** Kopie ohne quotePosition, wie vor #3182; die neue Fassung bleibt daneben unberechnet */
  async function aeltereKopie(id: string) {
    const document = await dokument(id);
    const lines = document.lines.map(({ quotePosition: _, ...line }: { quotePosition?: number }) => line);
    const [row] = await sql`insert into order_confirmations (number, number_year, number_counter, issue_date, contact_id, quote_id, document, pdf_sha256)
      select 'AB-ALT', number_year, 999, issue_date, contact_id, quote_id, ${JSON.stringify({ ...document, lines })}::text::jsonb, pdf_sha256
      from order_confirmations where id = ${id} returning id`;
    return row!.id as string;
  }

  async function nachbestellt(lines: Record<string, unknown>[], vorher: number[], nachher: number[], position: number) {
    const quote = await angebot(lines, {}, vorher);
    const alt = await aeltereKopie((await bestaetigen(quote.id)).id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", nachher);
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    const neu = await bestaetigen(quote.id, { lines: [{ position, quantity: lines[position - 1]!.quantity }] });
    await rechnungen.confirmationToInvoice(actor, alt, heute);
    return rechnungen.confirmationToInvoice(actor, neu.id, heute);
  }

  it("eine feste Position ohne Alternative ist in älteren Bestätigungen sicher zugeordnet", async () => {
    const lines = [einrichtung, { ...einrichtung, kind: "optional" }, { ...lizenz, kind: "optional" }];
    await expect(nachbestellt(lines, [], [3], 3)).resolves.toBeDefined();
  });

  it("zwei gleichlautende optionale Positionen bleiben mehrdeutig und sperren", async () => {
    const optional = { ...einrichtung, kind: "optional" };
    await expect(nachbestellt([lizenz, optional, optional], [3], [2, 3], 3)).rejects.toThrow("gibt es schon");
  });

  it("nennt im Formular die Nummern wie auf dem Angebot", async () => {
    const quote = await angebot([lizenz, { ...lizenz, kind: "alternative" }, einrichtung]);
    expect((await confirmations.confirmationQuotePreview(quote.id)).lines.map((l) => [l.quotePosition, l.number])).toEqual([
      [1, "1"],
      [3, "2"],
    ]);
  });

  it("eine Rechnungskorrektur gibt das zu viel Berechnete wieder frei", async () => {
    const quote = await angebot();
    const erste = await bestaetigen(quote.id, {
      lines: [
        { position: 1, quantity: 5_000 },
        { position: 2, quantity: 8_000 },
      ],
    });
    const zweite = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 15_000 }] });
    const fest = (id: string) => rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    await fest((await rechnungen.confirmationToInvoice(actor, erste.id, heute)).id);
    const zuViel = await rechnungen.confirmationToInvoice(actor, erste.id, heute, {
      quantities: [
        { position: 1, quantity: 15_000 },
        { position: 2, quantity: 1_000 },
      ],
    });
    await fest(zuViel.id);
    await expect(rechnungen.confirmationToInvoice(actor, zweite.id, heute)).rejects.toThrow("gibt es schon Rechnung");
    const [line] = await sql`select id from invoice_lines where invoice_id = ${zuViel.id} and confirmation_position = 1`;
    await fest((await rechnungen.createCorrection(actor, zuViel.id, heute, { kind: "auswahl", lineIds: [line!.id] } as never)).id);
    await fest((await rechnungen.confirmationToInvoice(actor, zweite.id, heute)).id);
  });

  it("eine Alternative zählt anteilig an ihrer angebotenen Menge", async () => {
    const quote = await angebot([
      { ...lizenz, quantity: 10_000 },
      { ...einrichtung, quantity: 5_000, kind: "alternative" },
    ]);
    const erste = await bestaetigen(quote.id, { lines: [{ position: 1, quantity: 5_000 }] });
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", [2]);
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    const zuViel = await bestaetigen(quote.id, { lines: [{ position: 2, quantity: 3_000 }] });
    const passt = await bestaetigen(quote.id, { lines: [{ position: 2, quantity: 2_000 }] });
    await rechnungen.finalizeInvoice(actor, (await rechnungen.confirmationToInvoice(actor, erste.id, heute)).id, kleinunternehmerStand);
    await expect(rechnungen.confirmationToInvoice(actor, zuViel.id, heute)).rejects.toThrow("gibt es schon Rechnung");
    await expect(rechnungen.confirmationToInvoice(actor, passt.id, heute)).resolves.toBeDefined();
  });

  it("eine andere Variante derselben Position zählt wie die Hauptposition", async () => {
    const quote = await angebot([lizenz, { ...lizenz, description: "Softwarelizenz Plus", kind: "alternative" }]);
    const erste = await bestaetigen(quote.id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen", [2]);
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    const zweite = await bestaetigen(quote.id);
    await rechnungen.confirmationToInvoice(actor, erste.id, heute);
    await expect(rechnungen.confirmationToInvoice(actor, zweite.id, heute)).rejects.toThrow("gibt es schon einen Rechnungsentwurf");
  });
});
