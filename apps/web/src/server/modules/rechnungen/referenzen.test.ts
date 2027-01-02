import { parseEInvoiceXml } from "@haben/dokumente";
import { execFileSync } from "node:child_process";
import { documentReferences } from "./order-references.ts";
import { lieferscheinZumAngebot, lieferscheinZurRechnung } from "./test-lieferschein.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { presentReferences } from "../../../../../../packages/dokumente/src/format.ts";
import { REFERENZ_ARTEN, referenzWerte } from "../../../lib/referenzen.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Text eines PDFs mit pdftotext (poppler-utils), Leerraum zusammengefasst; ohne das Werkzeug null */
function pdfText(pdf: Uint8Array): string | null {
  const dir = mkdtempSync(join(tmpdir(), "haben-referenzen-"));
  try {
    writeFileSync(join(dir, "beleg.pdf"), pdf);
    return execFileSync("pdftotext", [join(dir, "beleg.pdf"), "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Kopfblock im PDF: pdftotext liest die Spalte der Bezeichnungen vor der der Werte, also beide einzeln */
function expectMeta(text: string, label: string, value: string) {
  expect(text).toContain(label);
  expect(text).toContain(value);
}

/** Alle Referenzen aus EN 16931 zugleich, BT-18 mit Kennungsschema (#688) */
const ALLE = {
  buyerOrderReference: "4500012345",
  contractReference: "RV-2026-7",
  projectReference: "P-4711",
  sellerOrderReference: "AU-2026-17",
  despatchAdviceReference: "LS-0815",
  receivingAdviceReference: "WE-99",
  tenderReference: "VG-2026-3 Los 2",
  invoicedObjectIdentifier: "DE0001234567",
  invoicedObjectScheme: "AVE",
  buyerAccountingReference: "Kostenstelle 4200",
};

/** Bezeichnung und Wert im Kopf des PDFs */
const PDF_ZEILEN = [
  ["Ihre Bestellung", "4500012345"],
  ["Vertrag", "RV-2026-7"],
  ["Projekt", "P-4711"],
  ["Unser Auftrag", "AU-2026-17"],
  ["Lieferschein", "LS-0815"],
  ["Wareneingang", "WE-99"],
  ["Ausschreibung", "VG-2026-3 Los 2"],
  ["Abrechnungsobjekt", "DE0001234567"],
  ["Buchungsreferenz", "Kostenstelle 4200"],
] as const;

const REFS = { buyerOrderReference: "4500012345", sellerOrderReference: "AU-2026-17", despatchAdviceReference: "LS-0815" };

/** Referenzen an Rechnung, Angebot und Vorlage: BT-13, BT-14 und BT-16 aus #389, die übrigen aus #688 */
describe.skipIf(!testDatabaseUrl)("Referenzen an Rechnung und Angebot (Postgres)", () => {
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let orderDocuments: typeof import("./order-documents.ts");
  let externalReference: typeof import("./external-reference.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let recurring: typeof import("./recurring.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let contactId: string;

  const line = { description: "Wartung Oktober", quantity: 1000, unit: "Psch." as const, unitPrice: 50_000, taxRate: 1900 as const };

  const kunde = {
    kundennummer: "10001",
    name: "Nordwerk Software GmbH",
    strasse: "Hafenstraße 5",
    plz: "20457",
    ort: "Hamburg",
    land: "DE",
    email: "einkauf@nordwerk.example",
    ustId: "",
    iban: "",
    leitwegId: "",
    defaultFormat: null,
  };

  const invoiceDraft = (overrides = {}) => ({
    contactId,
    issueDate: "2026-10-02",
    serviceFrom: "2026-09-01",
    serviceTo: "2026-09-30",
    paymentTermDays: 14,
    format: "xrechnung-ubl" as const,
    note: "",
    lines: [line],
    ...overrides,
  });

  const quoteDraft = (overrides = {}) => ({
    contactId,
    issueDate: "2026-09-01",
    validUntil: "2026-09-30",
    serviceFrom: null,
    serviceTo: null,
    note: "",
    lines: [line],
    ...overrides,
  });

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    orderDocuments = await import("./order-documents.ts");
    externalReference = await import("./external-reference.ts");
    contacts = await import("../stammdaten/contacts.ts");
    confirmations = await import("./order-confirmations.ts");
    recurring = await import("./recurring.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate mail_log, recurring_invoices, order_confirmations, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    contactId = (await contacts.createContact(actor, kunde)).id;
  });

  it("speichert die Referenzen am Entwurf, getrimmt, und schreibt sie beim Festschreiben in XML und PDF", async () => {
    const created = await invoices.createDraft(actor, invoiceDraft({ ...REFS, buyerOrderReference: "  4500012345 " }));
    expect(created).toMatchObject(REFS);
    const final = await invoices.finalizeInvoice(actor, created.id, kleinunternehmerStand);
    expect(final.xml).toMatch(/<cac:OrderReference>\s*<cbc:ID>4500012345<\/cbc:ID>\s*<cbc:SalesOrderID>AU-2026-17<\/cbc:SalesOrderID>/);
    expect(final.xml).toMatch(/<cac:DespatchDocumentReference>\s*<cbc:ID>LS-0815<\/cbc:ID>/);
    const text = pdfText(final.pdf!);
    if (text !== null) {
      expectMeta(text, "Ihre Bestellung", "4500012345");
      expectMeta(text, "Unser Auftrag", "AU-2026-17");
      expectMeta(text, "Lieferschein", "LS-0815");
    }
  });

  it.each(["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const)("schreibt alle Referenzen zugleich in die E-Rechnung (%s)", async (format) => {
    const final = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft({ ...ALLE, format }))).id, kleinunternehmerStand);
    expect(final).toMatchObject(ALLE);
    // Zurückgelesen steht jede an ihrer Stelle; das Schema und die Geschäftsregeln prüft KoSIT (packages/dokumente, bun run kosit)
    expect(parseEInvoiceXml(final.xml!)).toMatchObject(ALLE);
    const text = pdfText(final.pdf!);
    if (text !== null) for (const [label, value] of PDF_ZEILEN) expectMeta(text, label, value);
  });

  it("nennt sie im Dokument in der Reihenfolge des Formulars", () => {
    expect(Object.values(presentReferences(documentReferences(ALLE).references)).slice(0, 9)).toEqual(REFERENZ_ARTEN.map(({ feld }) => ALLE[feld]));
    expect(PDF_ZEILEN.map(([, wert]) => wert)).toEqual(REFERENZ_ARTEN.map(({ feld }) => ALLE[feld]));
  });

  it("nennt sie im englischen PDF auf Englisch", async () => {
    const created = await invoices.createDraft(actor, invoiceDraft({ ...ALLE, format: "zugferd", language: "en" }));
    const text = pdfText((await invoices.finalizeInvoice(actor, created.id, kleinunternehmerStand)).pdf!);
    if (text !== null) for (const label of ["Your order", "Contract", "Project", "Our order", "Delivery note", "Tender"]) expect(text).toContain(label);
  });

  it("speichert ein Kennungsschema nur mit Abrechnungsobjekt, leere Referenzen als keine", async () => {
    const created = await invoices.createDraft(actor, invoiceDraft({ invoicedObjectScheme: "AVE", projectReference: "  " }));
    expect(created).toMatchObject({ invoicedObjectIdentifier: null, invoicedObjectScheme: null, projectReference: null });
    expect(invoices.draftSchema.safeParse(invoiceDraft({ invoicedObjectIdentifier: "1", invoicedObjectScheme: "XXX" })).success).toBe(false);
  });

  it("lässt ohne Referenzen alles wie bisher", async () => {
    const final = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft())).id, kleinunternehmerStand);
    expect(final).toMatchObject({ buyerOrderReference: "", sellerOrderReference: "", despatchAdviceReference: "" });
    expect(final.xml).not.toMatch(/OrderReference|DespatchDocumentReference/);
  });

  it("sperrt die Referenzen einer festgeschriebenen Rechnung", async () => {
    const final = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft(REFS))).id, kleinunternehmerStand);
    await expect(sql`update invoices set buyer_order_reference = 'anders' where id = ${final.id}`).rejects.toThrow();
  });

  it.each([
    "project_reference",
    "contract_reference",
    "receiving_advice_reference",
    "tender_reference",
    "invoiced_object_identifier",
    "invoiced_object_scheme",
    "buyer_accounting_reference",
  ])("sperrt %s an festgeschriebener Rechnung und Angebot, auch wenn sie leer war", async (spalte) => {
    const rechnung = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft())).id, kleinunternehmerStand);
    const angebot = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(ALLE))).id);
    await expect(sql`update invoices set ${sql(spalte)} = 'anders' where id = ${rechnung.id}`).rejects.toThrow(/festgeschrieben/);
    await expect(sql`update quotes set ${sql(spalte)} = 'anders' where id = ${angebot.id}`).rejects.toThrow(/festgeschrieben/);
  });

  it("übernimmt alle Referenzen in Storno und Rechnungskorrektur", async () => {
    const final = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft(ALLE))).id, kleinunternehmerStand);
    const correction = await invoices.createCorrection(actor, final.id, "2026-10-05");
    expect(correction).toMatchObject(ALLE);
    await invoices.deleteDraft(actor, correction.id);
    const storno = await invoices.cancelInvoice(actor, final.id, "2026-10-05");
    expect(storno).toMatchObject(ALLE);
    expect(storno.xml).toContain("<cbc:SalesOrderID>AU-2026-17</cbc:SalesOrderID>");
    expect(parseEInvoiceXml(storno.xml!)).toMatchObject(ALLE);
  });

  it("behält die Referenzen, wenn die API nur andere Felder ändert", async () => {
    const created = await invoices.createDraft(actor, invoiceDraft(ALLE));
    const { invoice, lines } = (await invoices.getInvoice(created.id))!;
    expect(externalReference.draftInputOf(invoice, lines)).toMatchObject(ALLE);
  });

  it("weist zu lange Referenzen zurück", () => {
    expect(invoices.draftSchema.safeParse(invoiceDraft({ buyerOrderReference: "x".repeat(101) })).success).toBe(false);
    expect(invoices.quoteDraftSchema.safeParse(quoteDraft({ despatchAdviceReference: "x".repeat(101) })).success).toBe(false);
  });

  it("speichert die Referenzen am Angebot, zeigt sie im PDF und übernimmt sie beim Kopieren", async () => {
    const created = await invoices.createQuoteDraft(actor, quoteDraft(ALLE));
    expect(created).toMatchObject(ALLE);
    const final = await quotes.finalizeQuote(actor, created.id);
    const text = pdfText(final.pdf!);
    if (text !== null) for (const [label, value] of PDF_ZEILEN) expectMeta(text, label, value);
    await expect(sql`update quotes set seller_order_reference = 'anders' where id = ${final.id}`).rejects.toThrow(/festgeschrieben/);
    expect(await quotes.copyQuote(actor, final.id, "2026-10-01")).toMatchObject(ALLE);
  });

  it("übernimmt alle Referenzen aus dem Angebot, Auftragsnummer ist die des Angebots", async () => {
    const quote = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(ALLE))).id);
    const invoice = await quotes.quoteToInvoice(actor, quote.id, "2026-10-01");
    expect(invoice).toMatchObject(ALLE);
    const plain = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft({ buyerOrderReference: "4500099999" }))).id);
    const fromPlain = await quotes.quoteToInvoice(actor, plain.id, "2026-10-01");
    // Ohne eigene Auftragsnummer im Angebot steht dessen Nummer in BT-14 (#389)
    expect(fromPlain).toMatchObject({ buyerOrderReference: "4500099999", sellerOrderReference: plain.number, despatchAdviceReference: "" });
  });

  it("übernimmt die Referenzen auch in Abschlags- und Schlussrechnung aus dem Angebot", async () => {
    const { sellerOrderReference: _eigene, ...ohneAuftrag } = ALLE;
    const quote = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(ohneAuftrag))).id);
    const abschlag = await quotes.quoteToInvoice(actor, quote.id, "2026-10-01", "abschlag");
    expect(abschlag).toMatchObject({ ...ohneAuftrag, sellerOrderReference: quote.number });
    // Den Betrag trägt man selbst ein; die Position bleibt sonst, wie sie ist
    const { invoice, lines } = (await invoices.getInvoice(abschlag.id))!;
    const input = externalReference.draftInputOf(invoice, lines);
    await invoices.updateDraft(actor, abschlag.id, { ...input, lines: input.lines.map((l) => ({ ...l, unitPrice: 20_000 })) });
    await invoices.finalizeInvoice(actor, abschlag.id, kleinunternehmerStand);
    // Ohne Umweg über das Angebot beginnt sie an der Abschlagsrechnung (/rechnungen/neu?schluss=…)
    expect(await invoices.openAbschlaege()).toMatchObject([{ id: abschlag.id, references: { ...ohneAuftrag, sellerOrderReference: quote.number } }]);
    const schluss = await quotes.quoteToInvoice(actor, quote.id, "2026-10-20", "schluss");
    expect(schluss).toMatchObject({ ...ohneAuftrag, sellerOrderReference: quote.number });
  });

  it("übernimmt sie über die Auftragsbestätigung; ohne Angebot kommen Bestellung und Vertrag vom Kunden", async () => {
    const quote = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(ALLE))).id);
    await invoices.setQuoteDecision(actor, quote.id, "angenommen");
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    const { confirmation: ausAngebot } = await confirmations.createOrderConfirmation(actor, { quoteId: quote.id }, "2026-10-01", { id: crypto.randomUUID() });
    // Welcher Lieferschein zur Rechnung gehört, sagt die Bestätigung nicht
    expect(await invoices.confirmationToInvoice(actor, ausAngebot.id, "2026-10-01")).toMatchObject({ ...ALLE, despatchAdviceReference: "" });

    const rahmen = await contacts.createContact(actor, { ...kunde, kundennummer: "10002", buyerOrderReference: "B-RAHMEN", contractReference: "RV-1" });
    const direkt = async (buyerOrderReference: string) => {
      const input = confirmations.directConfirmationSchema.parse({ contactId: rahmen.id, issueDate: "2026-10-02", lines: [line], buyerOrderReference });
      const { confirmation } = await confirmations.createOrderConfirmation(actor, input, "2026-10-02", { id: crypto.randomUUID() });
      return invoices.confirmationToInvoice(actor, confirmation.id, "2026-10-03");
    };
    expect(await direkt("Abruf 17")).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "RV-1" });
    expect(await direkt("")).toMatchObject({ buyerOrderReference: "B-RAHMEN", contractReference: "RV-1" });
  });

  it("bringt Rahmenvertrag, Abruf und Kommission der Bestätigung auf ihre PDFs und in den Rechnungsentwurf, mit und ohne Angebot (#4708)", async () => {
    const nummern = { buyerOrderReference: "Abruf 17", contractReference: "RV-2026-9", projectReference: "Neubau Halle 3" };
    const quote = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(ALLE))).id);
    await invoices.setQuoteDecision(actor, quote.id, "angenommen");
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    // Vorbelegt ins Formular: Fehlten sie dort, schickte es leere Texte, und leer heißt keine
    expect((await confirmations.confirmationQuotePreview(quote.id)).references).toEqual(ALLE);
    const ausAngebot = { ...ALLE, ...nummern, invoicedObjectIdentifier: "", invoicedObjectScheme: "" };
    for (const [eingabe, erwartet] of [
      [{ contactId, lines: [line], ...nummern }, nummern],
      // Genannte ersetzen die des Angebots, leer heißt keine und nimmt das Kennungsschema mit, die übrigen bleiben
      [{ quoteId: quote.id, ...nummern, invoicedObjectIdentifier: "" }, ausAngebot],
    ] as const) {
      const input = confirmations.orderConfirmationInputSchema.parse({ ...eingabe, issueDate: "2026-10-02" });
      const { confirmation } = await confirmations.createOrderConfirmation(actor, input, "2026-10-02", { id: crypto.randomUUID() });
      expect((await invoices.confirmationDeliveryState(confirmation.id))!.texts).toMatchObject(erwartet);
      const entwurf = await invoices.createDeliveryNoteDraft(actor, confirmation.id, "2026-10-02");
      const pdfs = [(await confirmations.loadOrderConfirmationPdf(confirmation.id))!.pdf, (await invoices.deliveryNoteFile(entwurf.id)).pdf];
      for (const text of pdfs.map(pdfText)) {
        if (text === null) continue;
        expectMeta(text, "Ihre Bestellung", "Abruf 17");
        expectMeta(text, "Vertrag", "RV-2026-9");
        expectMeta(text, "Projekt", "Neubau Halle 3");
        expect(text).not.toContain("P-4711");
      }
      expect(referenzWerte(await invoices.confirmationToInvoice(actor, confirmation.id, "2026-10-03"))).toMatchObject({
        ...erwartet,
        despatchAdviceReference: "",
      });
    }
  });

  it("speichert an der direkten Bestätigung auch den Lieferschein, ein Kennungsschema nur mit Abrechnungsobjekt (#4708)", async () => {
    const eingabe = { contactId, lines: [line], issueDate: "2026-10-02", despatchAdviceReference: "LS-0815", invoicedObjectScheme: "AVE" };
    const input = confirmations.orderConfirmationInputSchema.parse(eingabe);
    const { confirmation } = await confirmations.createOrderConfirmation(actor, input, "2026-10-02", { id: crypto.randomUUID() });
    expect((await invoices.confirmationDeliveryState(confirmation.id))!.texts).toMatchObject(referenzWerte({ despatchAdviceReference: "LS-0815" }));
  });

  it("nimmt sie aus der Vorlage in jeden Lauf, auch wenn der Kunde inzwischen andere Vorgaben hat", async () => {
    const { id: vorlage } = await recurring.createRecurring(actor, {
      ...{ name: "Wartung", active: true, contactId, format: "zugferd", paymentTermDays: 14, note: "", taxTreatment: "regulaer", exemptionReason: "" },
      ...{ lines: [line], recurrence: "P1M", nextDate: "2026-09-30", endDate: null, servicePeriod: "laufend", mode: "festschreiben" },
      ...ALLE,
    });
    await contacts.updateContact(actor, contactId, { ...kunde, contractReference: "RV-NEU" });
    expect(await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).toMatchObject({ created: 2, errors: [] });
    const { invoices: laeufe } = (await recurring.getRecurring(vorlage))!;
    expect(laeufe).toHaveLength(2);
    for (const { id } of laeufe) {
      const { invoice } = (await invoices.getInvoice(id))!;
      expect(invoice).toMatchObject(ALLE);
      expect(parseEInvoiceXml(invoice.xml!)).toMatchObject(ALLE);
    }
  });

  it("behält Bestellung und Vertrag am Kontakt, wenn ein Formular ohne die Felder speichert", async () => {
    await contacts.updateContact(actor, contactId, { ...kunde, buyerOrderReference: "B-RAHMEN", contractReference: "RV-1" });
    const { name: _name, ...ohne } = kunde;
    expect(await contacts.updateContact(actor, contactId, { ...ohne, name: "Nordwerk GmbH" })).toMatchObject({
      name: "Nordwerk GmbH",
      buyerOrderReference: "B-RAHMEN",
      contractReference: "RV-1",
    });
  });

  it("zeigt die Bestellnummer in Auftragsbestätigung und Lieferschein, dort auch die späteren Referenzen ohne die Lieferscheinnummer", async () => {
    const quote = await quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, quoteDraft(REFS))).id);
    await invoices.setQuoteDecision(actor, quote.id, "angenommen");
    const confirmation = pdfText((await orderDocuments.confirmationPdf(quote.id)).pdf);
    const note = pdfText((await lieferscheinZumAngebot(quote.id)).pdf);
    const final = await invoices.finalizeInvoice(actor, (await invoices.createDraft(actor, invoiceDraft(ALLE))).id, kleinunternehmerStand);
    const invoiceNote = pdfText((await lieferscheinZurRechnung(final.id)).pdf);
    if (confirmation === null || note === null || invoiceNote === null) return;
    expectMeta(confirmation, "Ihre Bestellung", "4500012345");
    expectMeta(note, "Ihre Bestellung", "4500012345");
    for (const [label, value] of PDF_ZEILEN.filter(([name]) => name !== "Lieferschein")) expectMeta(invoiceNote, label, value);
    expect(invoiceNote).not.toContain("LS-0815");
  });
});
