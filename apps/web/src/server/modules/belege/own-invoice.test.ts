import { DEFAULT_OPTIONS } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { alsBeleg } from "./test-kontierung.ts";
import { invoiceDocument, ownSeller } from "./own-invoice-fixtures.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { pdfDienst, schliesseBelegseiten } from "./pdf-dienst.ts";
import { scanPdf, textPdf } from "./test-text-pdf.ts";

/** Provisionsgutschrift einer Plattform: eigener Name im Anschriftfeld, „Gutschrift“ im Titel, eigene Steuernummer als Leistender */
const gutschriftPdf = () =>
  textPdf([
    [
      "\n\n\n\n\nPrintshop Nord GmbH | Hafenweg 3 | DE-20457 Hamburg",
      ownSeller.name,
      ownSeller.strasse,
      `${ownSeller.plz} ${ownSeller.ort}`,
      "Provisionsgutschrift Nr. PG-2026-0815",
      `08/2026 UmsatzsteuerID: ${ownSeller.ustId}, Steuernummer: ${ownSeller.steuernummer}`,
      "Designpreis 9,02 EUR 1,71 EUR 10,73 EUR",
    ].join("\n"),
  ]);

// Die KI wird nicht aufgerufen; je Test liefert die Auslesung feste Werte oder ist gar nicht eingerichtet.
vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(async () => true), extractDocument: vi.fn() };
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 2, 3]);

const kiFields = {
  supplierName: "Musterdesign Weber",
  supplierUstId: "DE811907980",
  invoiceNumber: "RE-2026-042",
  documentDate: "2026-10-01",
  dueDate: null,
  currency: "EUR",
  category: "werbung" as const,
  amounts: [{ taxRate: 1900 as const, net: 50_000, tax: 9_500 }],
  warnings: [],
};

const kiExtraction = {
  lieferant: "Musterdesign Weber",
  lieferantUstId: "DE811907980",
  empfaenger: "Kunde AG",
  empfaengerUstId: null,
  rechnungsnummer: "RE-2026-042",
  belegdatum: "2026-10-01",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  betraege: [{ steuersatz: "19" as const, netto: "500.00", steuer: "95.00" }],
  brutto: "595.00",
  kategorie: "werbung" as const,
  hinweis: null,
};

describe.skipIf(!testDatabaseUrl)("Eigene Ausgangsrechnung beim Beleg-Upload erkennen (Postgres)", () => {
  let documents: typeof import("./documents.ts");
  let extraction: typeof import("./extraction.ts");
  let dokumente: typeof import("@haben/dokumente");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    extraction = await import("./extraction.ts");
    dokumente = await import("@haben/dokumente");
  }, 30_000);

  afterAll(async () => {
    schliesseBelegseiten();
    await sql?.end();
  });

  beforeEach(async () => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(true);
    vi.mocked(extraction.extractDocument).mockReset();
    await leeren(sql)`truncate journal_lines, journal_entries, document_amounts, documents, exchange_rates, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, ust_id, steuernummer, bundesland, iban, plz)
      values (1, ${ownSeller.name}, 'SKR03', ${ownSeller.ustId}, ${ownSeller.steuernummer}, 'BW', ${ownSeller.iban}, ${ownSeller.plz})`;
  });

  it("eigene ZUGFeRD-Rechnung: Hinweis statt Ausgabe, ohne Kategorie", async () => {
    const { pdf } = await dokumente.buildEInvoice(invoiceDocument("eigene"));
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "RE-2026-042.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractedBy: "zugferd", extractionStatus: "fertig", category: null, invoiceNumber: "RE-2026-042" });
    expect(document.extractionError).toMatch(/^Das ist eine eigene Ausgangsrechnung, keine Ausgabe\./);
    expect(document.extraction).toMatchObject({ eigeneRechnung: { stufe: "sicher" } });
    expect(extraction.extractDocument).not.toHaveBeenCalled();
  });

  it("ZUGFeRD-Rechnung eines Lieferanten an uns bleibt ein normaler Beleg", async () => {
    const { pdf } = await dokumente.buildEInvoice(invoiceDocument("eingang"));
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "DS-77812.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractedBy: "zugferd", supplierName: "Druckerei Schulze GmbH", extractionError: null });
    expect(document.extraction).not.toHaveProperty("eigeneRechnung");
  });

  it("KI nennt die eigene Firma als Rechnungssteller: keine Kategorie, Hinweis vor den Warnungen", async () => {
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: kiExtraction, fields: { ...kiFields, warnings: ["Datum unleserlich"] } });
    const { id } = await documents.uploadDocument(actor, { bytes: JPEG, filename: "foto.jpg" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractedBy: "ki", category: null, supplierName: "Musterdesign Weber" });
    expect(document.extractionError).toMatch(/^Das ist eine eigene Ausgangsrechnung.*· Datum unleserlich$/);
  });

  it("eigene Rechnung mit Reverse-Charge-Hinweis an einen Kunden in der EU: kein § 13b am Beleg, Beträge wie ausgelesen", async () => {
    // Hier ist der Nutzer der leistende Unternehmer; die Steuer schuldet der Kunde, nicht er (§ 13b Abs. 5 UStG)
    const rc = {
      ...kiExtraction,
      empfaenger: "Kunde GmbH",
      empfaengerUstId: "ATU12345678",
      betraege: [{ steuersatz: "0" as const, netto: "500.00", steuer: "0.00" }],
      brutto: "500.00",
      kategorie: "fremdleistung" as const,
      reverseCharge: "eu" as const,
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: rc, fields: extraction.toFields(rc) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 9]), filename: "rc.jpg" });
    const result = (await documents.getDocument(id))!;
    expect(result.document.extractionError).toMatch(/^Das ist eine eigene Ausgangsrechnung/);
    expect(result.document).toMatchObject({ reverseCharge: null, category: null, net: 50_000, tax: 0, gross: 50_000 });
    expect(result.amounts.map((a) => ({ taxRate: a.taxRate, net: a.net, tax: a.tax }))).toEqual([{ taxRate: 0, net: 50_000, tax: 0 }]);
  });

  it("KI-Auslesung eines fremden Belegs: Kategorie wie bisher, kein Hinweis", async () => {
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: {
        ...kiExtraction,
        lieferant: "Druckerei Schulze GmbH",
        lieferantUstId: "DE812871812",
        empfaenger: ownSeller.name,
        empfaengerUstId: ownSeller.ustId,
      },
      fields: { ...kiFields, supplierName: "Druckerei Schulze GmbH", supplierUstId: "DE812871812" },
    });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 1]), filename: "druck.jpg" });
    const geladen = (await documents.getDocument(id))!;
    expect(alsBeleg(geladen)).toMatchObject({ category: "werbung", extractionError: null });
  });

  it("ohne KI-Auslesung: erhaltene Gutschrift an der Textebene erkannt, nicht als eigene Rechnung", async () => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(false);
    const { id } = await documents.uploadDocument(actor, { bytes: gutschriftPdf(), filename: "provisionsgutschrift.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractionStatus: "fertig", extractedBy: null, category: null });
    expect(document.extractionError).toMatch(/^Das ist eine Gutschrift deines Kunden an dich, keine Ausgabe\./);
    expect(document.extraction).toMatchObject({ gutschrift: { stufe: "sicher" } });
    expect(document.extraction).not.toHaveProperty("eigeneRechnung");
  });

  it("KI-Auslesung: Gutschrift bleibt eine Gutschrift, auch mit Beträgen als Gutschrift an uns", async () => {
    const gelesen = {
      ...kiExtraction,
      lieferant: "Printshop Nord GmbH",
      lieferantUstId: "DE999999999",
      empfaenger: ownSeller.name,
      rechnungsnummer: "PG-2026-0815",
      belegdatum: "2026-09-15",
      istGutschrift: true,
      betraege: [{ steuersatz: "19" as const, netto: "9.02", steuer: "1.71" }],
      brutto: "10.73",
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: gelesen, fields: extraction.toFields(gelesen) });
    const { id } = await documents.uploadDocument(actor, { bytes: gutschriftPdf(), filename: "provisionsgutschrift.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractedBy: "ki", category: null, supplierName: "Printshop Nord GmbH" });
    expect(document.extractionError).toMatch(/^Das ist eine Gutschrift deines Kunden an dich, keine Ausgabe\./);
    expect(document.extraction).toMatchObject({ gutschrift: { stufe: "sicher" } });
    expect(document.extraction).not.toHaveProperty("eigeneRechnung");
  });

  it("KI-Auslesung: ein mit Minus gedruckter Betrag wird nicht als erhaltene Gutschrift erkannt", async () => {
    const gelesen = {
      ...kiExtraction,
      lieferant: "Printshop Nord GmbH",
      lieferantUstId: "DE999999999",
      empfaenger: ownSeller.name,
      rechnungsnummer: "PG-2026-0815",
      belegdatum: "2026-09-15",
      istGutschrift: false,
      betraege: [{ steuersatz: "19" as const, netto: "-595.00", steuer: "-113.05" }],
      brutto: "-595.00",
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: gelesen, fields: extraction.toFields(gelesen) });
    const { id } = await documents.uploadDocument(actor, { bytes: gutschriftPdf(), filename: "provisionsgutschrift.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document.extraction).not.toHaveProperty("gutschrift");
  });

  it("ohne KI-Auslesung: eigene PDF-Rechnung ohne XML an der Textebene erkannt", async () => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(false);
    const pdf = dokumente.renderInvoicePdf(invoiceDocument("eigene"));
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "shop-rechnung.pdf" });
    const { document } = (await documents.getDocument(id))!;
    expect(document).toMatchObject({ extractionStatus: "fertig", extractedBy: null, category: null });
    expect(document.extractionError).toMatch(/^Das ist eine eigene Ausgangsrechnung/);
    expect(document.extraction).toMatchObject({ eigeneRechnung: { stufe: "sicher" } });
  });

  it("ohne KI-Auslesung: PDF eines Lieferanten ohne GiroCode bleibt unberührt", async () => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(false);
    const pdf = dokumente.renderInvoicePdf({ ...invoiceDocument("eingang"), options: { ...DEFAULT_OPTIONS, giroCode: false } });
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "lieferant.pdf" });
    expect((await documents.getDocument(id))!.document).toMatchObject({
      extractionStatus: "keine",
      extractionError: null,
      extraction: null,
      statedGross: null,
    });
  });

  it("ohne KI-Auslesung: beim Lieferanten mit GiroCode nur der Vorschlag, kein Hinweis auf eigene Rechnung", async () => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(false);
    const pdf = dokumente.renderInvoicePdf(invoiceDocument("eingang"));
    const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "lieferant.pdf" });
    const doc = (await documents.getDocument(id))!.document;
    expect(doc).toMatchObject({ extractionStatus: "keine", extractionError: null, statedGross: 59500 });
    expect(doc.extraction).toEqual({
      lautBeleg: { gesamt: 59500, steuer: {}, zeilen: false },
      girocode: { name: "Druckerei Schulze GmbH", iban: "DE92760700120750007700", amount: 59500, text: expect.stringContaining("DS-77812") },
    });
  });

  it.each(["Scan", "Lesefehler"])("ohne KI-Auslesung: %s verhindert den Upload nicht und erzeugt keinen Hinweis", async (fall) => {
    vi.mocked(extraction.extractionAvailable).mockResolvedValue(false);
    const pdf = fall === "Scan" ? scanPdf() : dokumente.renderInvoicePdf(invoiceDocument("eigene"));
    const read = vi.spyOn(pdfDienst().leser, "pageText");
    if (fall === "Lesefehler") read.mockRejectedValue(new Error("PDF nicht lesbar"));
    try {
      const { id } = await documents.uploadDocument(actor, { bytes: pdf, filename: "beleg.pdf" });
      expect(read).toHaveBeenCalled();
      expect((await documents.getDocument(id))!.document).toMatchObject({ extractionStatus: "keine", extractionError: null, extraction: null });
    } finally {
      read.mockRestore();
    }
  });

  it("Rechnung, die es in Haben gibt: nur mit gleicher Nummer und gleichem Betrag", async () => {
    const stammdaten = await import("../stammdaten/index.ts");
    const rechnungen = await import("../rechnungen/index.ts");
    await sql`update company set strasse = ${ownSeller.strasse}, ort = ${ownSeller.ort}, email = ${ownSeller.email} where id = 1`;
    const contact = await stammdaten.createContact(actor, {
      kundennummer: "10001",
      name: "Kunde AG",
      strasse: "Hauptstraße 5",
      plz: "10115",
      ort: "Berlin",
      land: "DE",
      email: "a@kunde.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const draft = await rechnungen.createDraft(actor, {
      contactId: contact.id,
      issueDate: "2026-10-01",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Gestaltung Flyer", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    });
    const { number } = await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    // Die KI erkennt keinen Rechnungssteller, nur Nummer und Beträge
    const anonymous = { ...kiExtraction, lieferant: null, lieferantUstId: null, empfaenger: null };
    const fields = { ...kiFields, supplierName: "", supplierUstId: "", invoiceNumber: number! };
    vi.mocked(extraction.extractDocument)
      .mockResolvedValueOnce({ extraction: anonymous, fields })
      .mockResolvedValueOnce({ extraction: anonymous, fields: { ...fields, amounts: [{ taxRate: 1900, net: 40_000, tax: 7_600 }] } });

    const same = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 2]), filename: "a.jpg" });
    const sameDoc = (await documents.getDocument(same.id))!.document;
    expect(sameDoc.extractionError).toContain(`Die Rechnung ${number} hast du in Haben geschrieben.`);
    expect(sameDoc.category).toBeNull();

    const other = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, 3]), filename: "b.jpg" });
    const anderer = (await documents.getDocument(other.id))!;
    expect(alsBeleg(anderer)).toMatchObject({ extractionError: null, category: "werbung" });
  });
});
