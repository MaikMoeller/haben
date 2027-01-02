import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Berechnete Menge je Position nach Rechnungskorrekturen und der Rahmen eines Entwurfs zur Bestätigung (#3845) */
describe.skipIf(!testDatabaseUrl)("Rechnung zur Auftragsbestätigung: Korrekturen und Rahmen (Postgres)", () => {
  let rechnungen: typeof import("./index.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-05";
  let contactId: string;
  const lines = [
    { description: "Steuergerät SG-200", quantity: 10_000, unit: "Stk." as const, unitPrice: 25_000, taxRate: 1900 as const },
    {
      description: "Montagesatz",
      quantity: 4_000,
      unit: "Stk." as const,
      unitPrice: 3_500,
      taxRate: 1900 as const,
      discount: { kind: "prozent" as const, value: 1000 },
    },
  ];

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

  async function bestaetigung(extra: Record<string, unknown> = {}) {
    const input = confirmations.directConfirmationSchema.parse({ contactId, issueDate: "2026-10-02", lines, buyerOrderReference: "PO-77", ...extra });
    return (await confirmations.createOrderConfirmation(actor, input, heute, { id: crypto.randomUUID() })).confirmation;
  }

  const zeilen = async (invoiceId: string) =>
    (await sql`select quantity, confirmation_position, net from invoice_lines where invoice_id = ${invoiceId} order by position`).map((r) => [
      r.confirmation_position,
      r.quantity,
      Number(r.net),
    ]);
  const berechnet = async (confirmationId: string) => {
    const { final, drafts } = await rechnungen.invoicedByPosition((await import("../../db/index.ts")).db, confirmationId);
    return { final: Object.fromEntries(final), drafts: Object.fromEntries(drafts) };
  };

  /** Festgeschriebene Rechnung über die 10 Steuergeräte und eine Korrektur dazu, deren Position `aendere` anpasst */
  async function korrigiert(aendere: (zeile: { quantity: number; unitPrice: number }) => { quantity: number; unitPrice: number }, festschreiben = true) {
    const { draftInputOf } = await import("./external-reference.ts");
    const confirmation = await bestaetigung();
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, { quantities: [{ position: 1, quantity: 10_000 }] });
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    const { invoice, lines: rows } = (await rechnungen.getInvoice(korrektur.id))!;
    const input = draftInputOf(invoice, rows);
    await rechnungen.updateDraft(actor, korrektur.id, { ...input, lines: [{ ...input.lines[0]!, ...aendere(input.lines[0]!) }] });
    if (festschreiben) await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    return { confirmation, rechnung };
  }

  it("eine festgeschriebene Korrektur über 5 Stück mindert das Berechnete, die nächste Rechnung nimmt sie als offen (#3845)", async () => {
    const { confirmation } = await korrigiert((z) => ({ ...z, quantity: 5_000 }));
    expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 5_000 }, drafts: {} });
    const naechste = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    expect((await zeilen(naechste.id)).map((z) => z.slice(0, 2))).toEqual([
      [1, 5_000],
      [2, 4_000],
    ]);
  });

  it("mit negativer Menge zum selben Preis zählt die Korrektur genauso (#3845)", async () => {
    const { confirmation } = await korrigiert((z) => ({ quantity: -3_000, unitPrice: -z.unitPrice }));
    expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 7_000 }, drafts: {} });
  });

  it("eine reine Preiskorrektur nimmt keine Menge zurück (#3845)", async () => {
    const { confirmation } = await korrigiert((z) => ({ ...z, unitPrice: z.unitPrice / 5 }));
    expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 10_000 }, drafts: {} });
  });

  it("der Entwurf einer Korrektur zählt noch nicht (#3845)", async () => {
    const { confirmation } = await korrigiert((z) => ({ ...z, quantity: 5_000 }), false);
    expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 10_000 }, drafts: {} });
  });

  it("Storno nach einer Korrektur nimmt alles zurück, nicht mehr als berechnet war (#3845)", async () => {
    const { confirmation, rechnung } = await korrigiert((z) => ({ ...z, quantity: 5_000 }));
    await rechnungen.cancelInvoice(actor, rechnung.id, heute);
    expect(await berechnet(confirmation.id)).toEqual({ final: {}, drafts: {} });
  });

  it("der Rahmen eines Entwurfs: bestätigt und was die übrigen Rechnungen und Entwürfe berechnen (#3845)", async () => {
    const confirmation = await bestaetigung();
    const erste = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, { quantities: [{ position: 1, quantity: 7_000 }] });
    await rechnungen.finalizeInvoice(actor, erste.id, kleinunternehmerStand);
    const entwurf = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, { quantities: [{ position: 1, quantity: 5_000 }] });
    await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, { quantities: [{ position: 1, quantity: 1_000 }] });
    expect(await rechnungen.confirmationFrame(entwurf.id)).toEqual([
      { position: 1, unit: "Stk.", confirmed: 10_000, others: 8_000, cancelled: false },
      { position: 2, unit: "Stk.", confirmed: 4_000, others: 0, cancelled: false },
    ]);
    expect(await rechnungen.confirmationFrame((await rechnungen.createDraft(actor, { ...(await leererEntwurf(erste.id)), quoteId: null })).id)).toEqual([]);
  });

  const leererEntwurf = async (invoiceId: string) => {
    const { invoice, lines: rows } = (await rechnungen.getInvoice(invoiceId))!;
    return rechnungen.draftInputOf(invoice, rows);
  };

  type Zeile = ReturnType<typeof rechnungen.draftInputOf>["lines"][number];

  /** Festgeschriebene Rechnung zur Bestätigung und eine festgeschriebene Korrektur mit angepassten Positionen */
  async function mitKorrektur(korrigiere: (zeilen: Zeile[]) => Zeile[], vorher?: (zeilen: Zeile[]) => Zeile[]) {
    const confirmation = await bestaetigung();
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, { quantities: [{ position: 1, quantity: 10_000 }] });
    if (vorher) {
      const input = await leererEntwurf(rechnung.id);
      await rechnungen.updateDraft(actor, rechnung.id, { ...input, lines: vorher(input.lines) });
    }
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    const input = await leererEntwurf(korrektur.id);
    await rechnungen.updateDraft(actor, korrektur.id, { ...input, lines: korrigiere(input.lines) });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    return confirmation;
  }

  it("ein Nachlass über den Rabatt der Korrekturposition nimmt keine Menge zurück (#3845)", async () => {
    for (const discount of [
      { kind: "prozent" as const, value: 9000 },
      { kind: "betrag" as const, value: -200_000 },
    ]) {
      const confirmation = await mitKorrektur((zeilen) => [{ ...zeilen[0]!, discount }]);
      expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 10_000 }, drafts: {} });
    }
  });

  it("zwei Zeilen derselben Position zählen eine Korrektur nur einmal (#3845)", async () => {
    const confirmation = await mitKorrektur(
      (zeilen) => [{ ...zeilen[0]!, quantity: 3_000 }],
      (zeilen) => [
        { ...zeilen[0]!, quantity: 6_000 },
        { ...zeilen[0]!, quantity: 4_000 },
      ],
    );
    expect(await berechnet(confirmation.id)).toEqual({ final: { 1: 7_000 }, drafts: {} });
  });

  it("alles zurückgenommen: ein fester Gesamtrabatt lässt sich wieder auf einmal berechnen (#3845)", async () => {
    const confirmation = await bestaetigung({ discount: { kind: "betrag", value: 1_000 } });
    const bar = { payment: { paymentMethod: "bereits_bezahlt" as const, paidVia: "bar" as const, paidOn: heute } };
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute, bar);
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await rechnungen.confirmationToInvoice(actor, confirmation.id, heute)).discountAmount).toBe(1_000);
  });

  it("ein Nachlass über einen erhöhten festen Rabatt nimmt keine Menge zurück, an Position und Beleg (#3845)", async () => {
    const fest = { kind: "betrag" as const, value: 1_000 };
    const nachlass = { kind: "betrag" as const, value: -249_000 };
    for (const ort of ["position", "beleg"] as const) {
      const confirmation = await bestaetigung(ort === "beleg" ? { discount: fest } : { lines: [{ ...lines[0]!, discount: fest }] });
      const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
      await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
      const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
      const input = await leererEntwurf(korrektur.id);
      const erste = input.lines[0]!;
      await rechnungen.updateDraft(actor, korrektur.id, {
        ...input,
        ...(ort === "beleg" ? { discount: nachlass, lines: [erste] } : { lines: [{ ...erste, discount: nachlass }] }),
      });
      await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
      expect((await berechnet(confirmation.id)).final[1]).toBe(10_000);
    }
  });

  it("eine Positionsauswahl zählt auch, wenn Haben den festen Gesamtrabatt dafür in die Positionen legt (#3845)", async () => {
    const handbuch = { description: "Handbuch", quantity: 1_000, unit: "Stk." as const, unitPrice: 10_000, taxRate: 700 as const };
    const confirmation = await bestaetigung({
      lines: [lines[0]!, { ...lines[1]!, discount: null }, handbuch],
      discount: { kind: "betrag", value: 1_000 },
    });
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const rows = (await rechnungen.getInvoice(rechnung.id))!.lines;
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute, { kind: "positionen", lineIds: [rows[0]!.id, rows[2]!.id] });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await berechnet(confirmation.id)).final).toEqual({ 1: 0, 2: 4_000, 3: 0 });
  });

  it("brutto mit zwei Steuersätzen und festem Gesamtrabatt zählt die Auswahl jeder Position (#3845)", async () => {
    const pos = (description: string, taxRate: 1900 | 700) => ({ description, quantity: 1_000, unit: "Stk." as const, unitPrice: 10_000, taxRate });
    for (const auswahl of [0, 1]) {
      const confirmation = await bestaetigung({ priceMode: "brutto", lines: [pos("A", 1900), pos("B", 700)], discount: { kind: "betrag", value: 2_000 } });
      const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
      await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
      const rows = (await rechnungen.getInvoice(rechnung.id))!.lines;
      const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute, { kind: "positionen", lineIds: [rows[auswahl]!.id] });
      await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
      expect((await berechnet(confirmation.id)).final[auswahl + 1]).toBe(0);
    }
  });

  it("Abzugszeilen einer Schlussrechnung gehören nicht zur Grundlage des Gesamtrabatts (#3845)", async () => {
    const confirmation = await bestaetigung({ lines: [lines[0]!], discount: { kind: "betrag", value: 10_000 } });
    const schluss = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    const vorlage = await leererEntwurf(schluss.id);
    const abschlag = await rechnungen.createDraft(actor, {
      ...vorlage,
      variant: "abschlag",
      advanceType: "anzahlung",
      discount: null,
      lines: [{ ...vorlage.lines[0]!, quantity: 1_000, unitPrice: 100_000, confirmationPosition: null }],
    });
    await rechnungen.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    await rechnungen.updateDraft(actor, schluss.id, { ...vorlage, variant: "schluss", deducts: [abschlag.id] });
    await rechnungen.finalizeInvoice(actor, schluss.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, schluss.id, heute);
    const input = await leererEntwurf(korrektur.id);
    await rechnungen.updateDraft(actor, korrektur.id, {
      ...input,
      discount: { kind: "betrag", value: -5_000 },
      lines: [{ ...input.lines[0]!, quantity: 5_000 }],
    });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await berechnet(confirmation.id)).final).toEqual({ 1: 5_000 });
  });

  it("bei prozentualem Gesamtrabatt nimmt die Teilkorrektur Menge zurück (#3845)", async () => {
    const confirmation = await bestaetigung({ lines: [lines[0]!], discount: { kind: "prozent", value: 1_000 } });
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    const input = await leererEntwurf(korrektur.id);
    await rechnungen.updateDraft(actor, korrektur.id, { ...input, lines: [{ ...input.lines[0]!, quantity: 5_000 }] });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await berechnet(confirmation.id)).final).toEqual({ 1: 5_000 });
  });

  it("„Position zurück, neue dazu“ ist eine Preiskorrektur; nur was nicht neu berechnet wird, ist zurückgenommen (#3845)", async () => {
    for (const [neu, erwartet] of [
      [10_000, 10_000],
      [4_000, 4_000],
    ] as const) {
      const confirmation = await bestaetigung({ lines: [lines[0]!] });
      const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
      await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
      const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
      const input = await leererEntwurf(korrektur.id);
      const zurueck = input.lines[0]!;
      await rechnungen.updateDraft(actor, korrektur.id, {
        ...input,
        lines: [zurueck, { ...zurueck, quantity: neu, unitPrice: 20_000, confirmationPosition: null }],
      });
      await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
      expect((await berechnet(confirmation.id)).final).toEqual({ 1: erwartet });
    }
  });

  it("zurück und neu bei festem Gesamtrabatt: die neue Zeile gehört nicht zur Grundlage der Rücknahme (#3845)", async () => {
    const confirmation = await bestaetigung({ lines: [lines[0]!], discount: { kind: "betrag", value: 10_000 } });
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    const input = await leererEntwurf(korrektur.id);
    const zurueck = input.lines[0]!;
    await rechnungen.updateDraft(actor, korrektur.id, {
      ...input,
      lines: [zurueck, { ...zurueck, quantity: 4_000, unitPrice: 20_000, confirmationPosition: null }],
    });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await berechnet(confirmation.id)).final).toEqual({ 1: 4_000 });
  });

  it("eine neue Zeile ersetzt zuerst die gleichnamige zurückgenommene Zeile ohne Bezug (#3845)", async () => {
    const confirmation = await bestaetigung({ lines: [lines[0]!] });
    const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
    const vorlage = await leererEntwurf(rechnung.id);
    const zusatz = { ...vorlage.lines[0]!, quantity: 2_000, confirmationPosition: null };
    await rechnungen.updateDraft(actor, rechnung.id, { ...vorlage, lines: [vorlage.lines[0]!, zusatz] });
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
    const input = await leererEntwurf(korrektur.id);
    await rechnungen.updateDraft(actor, korrektur.id, {
      ...input,
      lines: [...input.lines, { ...input.lines[1]!, unitPrice: 20_000, confirmationPosition: null }],
    });
    await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
    expect((await berechnet(confirmation.id)).final).toEqual({ 1: 0 });
  });

  it("eine neue Zeile mit anderer Bezeichnung oder Einheit ersetzt die zurückgenommene Menge nicht (#3845)", async () => {
    for (const anders of [{ description: "Steuergerät, neuer Preis" }, { unit: "Std." as const }]) {
      const confirmation = await bestaetigung({ lines: [lines[0]!] });
      const rechnung = await rechnungen.confirmationToInvoice(actor, confirmation.id, heute);
      await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
      const korrektur = await rechnungen.createCorrection(actor, rechnung.id, heute);
      const input = await leererEntwurf(korrektur.id);
      const zurueck = input.lines[0]!;
      await rechnungen.updateDraft(actor, korrektur.id, {
        ...input,
        lines: [zurueck, { ...zurueck, ...anders, unitPrice: 20_000, confirmationPosition: null }],
      });
      await rechnungen.finalizeInvoice(actor, korrektur.id, kleinunternehmerStand);
      expect((await berechnet(confirmation.id)).final).toEqual({ 1: 0 });
    }
  });
});
