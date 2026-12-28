import { describe, expect, it } from "vitest";
import { pdfData } from "./pdf.ts";
import { quotePdfData } from "./quote.ts";
import { confirmationPdfData, deliveryNotePdfData } from "./order.ts";
import { ALLE_REFERENZEN, sampleBuyer, sampleDocument, sampleSeller } from "./samples.ts";
import type { InvoiceFormat, OrderReferences } from "./types.ts";
import { buildEInvoice } from "./xml.ts";

// Bestellnummer des Kunden (BT-13), eigene Auftragsnummer (BT-14) und Lieferschein (BT-16) nach EN 16931-1.
// Syntax: UBL cac:OrderReference/cbc:ID, cbc:SalesOrderID, cac:DespatchDocumentReference/cbc:ID (PEPPOL BIS Billing 3.0);
// CII ram:BuyerOrderReferencedDocument, ram:SellerOrderReferencedDocument (in ApplicableHeaderTradeAgreement) und
// ram:DespatchAdviceReferencedDocument (in ApplicableHeaderTradeDelivery), je mit ram:IssuerAssignedID.
// Factur-X/ZUGFeRD 2.5 erlaubt alle drei im Profil EN 16931 (FACTUR-X_EN16931.xsd).

const references: OrderReferences = { buyerOrder: "4500012345", sellerOrder: "AN-2026-007", despatchAdvice: "LS-0815" };
const FORMATS: InvoiceFormat[] = ["zugferd", "xrechnung-cii", "xrechnung-ubl"];

// Die Stelle je Syntax nennen EN 16931-3-2 (UBL) und EN 16931-3-3 (CII); KoSIT prüft dieselben Beispiele (scripts/kosit-check.ts)
describe("Alle Referenzen von BT-11 bis BT-19", () => {
  const cii = (name: string, id: string, rest = "") =>
    new RegExp(`<ram:${name}>\\s*<ram:IssuerAssignedID>${id}</ram:IssuerAssignedID>${rest}\\s*</ram:${name}>`);
  it.each(["zugferd", "xrechnung-cii"] as const)("schreibt jede an ihre Stelle im CII (%s)", async (format) => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format }), references: ALLE_REFERENZEN });
    expect(xml).toMatch(cii("ContractReferencedDocument", "RV-2026-03"));
    expect(xml).toMatch(cii("ReceivingAdviceReferencedDocument", "WE-5501"));
    expect(xml).toMatch(cii("AdditionalReferencedDocument", "2026/S 114-Los 2", "\\s*<ram:TypeCode>50</ram:TypeCode>"));
    expect(xml).toMatch(
      cii("AdditionalReferencedDocument", "DE0001234567", "\\s*<ram:TypeCode>130</ram:TypeCode>\\s*<ram:ReferenceTypeCode>AVE</ram:ReferenceTypeCode>"),
    );
    expect(xml).toMatch(/<ram:SpecifiedProcuringProject>\s*<ram:ID>PRJ-77<\/ram:ID>/);
    expect(xml).toMatch(/<ram:ReceivableSpecifiedTradeAccountingAccount>\s*<ram:ID>KST 4711<\/ram:ID>/);
  });

  it("schreibt jede an ihre Stelle im UBL", async () => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format: "xrechnung-ubl" }), references: ALLE_REFERENZEN });
    expect(xml).toContain("<cbc:AccountingCost>KST 4711</cbc:AccountingCost>");
    for (const [name, id] of [
      ["ReceiptDocumentReference", "WE-5501"],
      ["OriginatorDocumentReference", "2026/S 114-Los 2"],
      ["ContractDocumentReference", "RV-2026-03"],
      ["ProjectReference", "PRJ-77"],
    ])
      expect(xml).toMatch(new RegExp(`<cac:${name}>\\s*<cbc:ID>${id}</cbc:ID>\\s*</cac:${name}>`));
    expect(xml).toMatch(
      /<cac:AdditionalDocumentReference>\s*<cbc:ID schemeID="AVE">DE0001234567<\/cbc:ID>\s*<cbc:DocumentTypeCode>130<\/cbc:DocumentTypeCode>/,
    );
  });

  it.each(FORMATS)("steht neben einer rechnungsbegründenden Unterlage (BG-24, %s)", async (format) => {
    const unterlage = { id: "Anlage 1", filename: "nachweis.pdf", mimeCode: "application/pdf" as const, content: new TextEncoder().encode("%PDF") };
    const { xml } = await buildEInvoice({ ...sampleDocument({ format }), references: ALLE_REFERENZEN, supportingDocuments: [unterlage] });
    expect(xml).toContain("DE0001234567");
    expect(xml).toContain("Anlage 1");
  });

  it.each(FORMATS)("schreibt ein Schema nur mit Objekt und ein Objekt auch ohne Schema (%s)", async (format) => {
    const ohneObjekt = await buildEInvoice({ ...sampleDocument({ format }), references: { invoicedObjectScheme: "AVE" } });
    expect(ohneObjekt.xml).not.toContain("AVE");
    const ohneSchema = await buildEInvoice({ ...sampleDocument({ format }), references: { invoicedObject: "MIETE-7" } });
    expect(ohneSchema.xml).toContain(">MIETE-7<");
    expect(ohneSchema.xml).not.toMatch(/schemeID="">|ReferenceTypeCode/);
  });

  it("zeigt sie im Kopfblock auf Deutsch und Englisch", () => {
    const zeilen = (language: "de" | "en") =>
      pdfData({ ...sampleDocument(), language, references: ALLE_REFERENZEN })
        .meta.slice(-9)
        .map((m) => [m.label, m.value, m.group]);
    expect(zeilen("de")).toEqual([
      ["Ihre Bestellung", "4500012345", undefined],
      ["Vertrag", "RV-2026-03", "referenz"],
      ["Projekt", "PRJ-77", "referenz"],
      ["Unser Auftrag", "AN-2026-007", "referenz"],
      ["Lieferschein", "LS-0815", "referenz"],
      ["Wareneingang", "WE-5501", "referenz"],
      ["Ausschreibung / Los", "2026/S 114-Los 2", "referenz"],
      ["Abrechnungsobjekt", "DE0001234567", "referenz"],
      ["Ihre Buchungsreferenz", "KST 4711", "referenz"],
    ]);
    expect(zeilen("en").map(([label]) => label)).toEqual([
      "Your order",
      "Contract",
      "Project",
      "Our order",
      "Delivery note",
      "Goods receipt",
      "Tender or lot",
      "Invoiced object",
      "Your accounting reference",
    ]);
  });
});

describe("Referenzen in der E-Rechnung", () => {
  it.each(["zugferd", "xrechnung-cii"] as const)("schreibt BT-13, BT-14 und BT-16 an ihre Stelle im CII (%s)", async (format) => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format }), references });
    const agreement = xml.match(/<ram:ApplicableHeaderTradeAgreement>([\s\S]*?)<\/ram:ApplicableHeaderTradeAgreement>/)?.[1] ?? "";
    // Reihenfolge laut Schema: SellerOrderReferencedDocument vor BuyerOrderReferencedDocument
    expect(agreement).toMatch(
      /<ram:SellerOrderReferencedDocument>\s*<ram:IssuerAssignedID>AN-2026-007<\/ram:IssuerAssignedID>\s*<\/ram:SellerOrderReferencedDocument>\s*<ram:BuyerOrderReferencedDocument>\s*<ram:IssuerAssignedID>4500012345<\/ram:IssuerAssignedID>\s*<\/ram:BuyerOrderReferencedDocument>/,
    );
    const delivery = xml.match(/<ram:ApplicableHeaderTradeDelivery>([\s\S]*?)<\/ram:ApplicableHeaderTradeDelivery>/)?.[1] ?? "";
    // Nach dem Lieferdatum (ActualDeliverySupplyChainEvent), falls vorhanden
    expect(delivery).toMatch(
      /<ram:DespatchAdviceReferencedDocument>\s*<ram:IssuerAssignedID>LS-0815<\/ram:IssuerAssignedID>\s*<\/ram:DespatchAdviceReferencedDocument>\s*$/,
    );
    for (const value of Object.values(references)) expect(xml.split(value).length - 1).toBe(1);
  });

  it("schreibt BT-16 im CII hinter das Lieferdatum", async () => {
    const doc = { ...sampleDocument({ format: "xrechnung-cii" }), serviceFrom: "2026-09-30", serviceTo: "2026-09-30", references };
    const { xml } = await buildEInvoice(doc);
    expect(xml).toMatch(/<\/ram:ActualDeliverySupplyChainEvent>\s*<ram:DespatchAdviceReferencedDocument>/);
  });

  it("schreibt BT-13, BT-14 und BT-16 ins UBL", async () => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format: "xrechnung-ubl" }), references });
    expect(xml).toMatch(/<cac:OrderReference>\s*<cbc:ID>4500012345<\/cbc:ID>\s*<cbc:SalesOrderID>AN-2026-007<\/cbc:SalesOrderID>\s*<\/cac:OrderReference>/);
    expect(xml).toMatch(/<cac:DespatchDocumentReference>\s*<cbc:ID>LS-0815<\/cbc:ID>\s*<\/cac:DespatchDocumentReference>/);
  });

  it("setzt im UBL ohne Bestellnummer NA in cbc:ID, wenn es eine Auftragsnummer gibt (PEPPOL, cac:OrderReference/cbc:ID)", async () => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format: "xrechnung-ubl" }), references: { sellerOrder: "AN-2026-007" } });
    expect(xml).toMatch(/<cac:OrderReference>\s*<cbc:ID>NA<\/cbc:ID>\s*<cbc:SalesOrderID>AN-2026-007<\/cbc:SalesOrderID>/);
    const cii = await buildEInvoice({ ...sampleDocument({ format: "xrechnung-cii" }), references: { sellerOrder: "AN-2026-007" } });
    expect(cii.xml).not.toContain("BuyerOrderReferencedDocument");
    expect(cii.xml).not.toContain(">NA<");
  });

  it.each(FORMATS)("schreibt jede Referenz auch allein (%s)", async (format) => {
    for (const [key, value] of Object.entries(references)) {
      const { xml } = await buildEInvoice({ ...sampleDocument({ format }), references: { [key]: value } });
      expect(xml).toContain(`>${value}<`);
    }
  });

  it.each(FORMATS)("schreibt ohne Referenzen nichts davon (%s)", async (format) => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ format }), references: { buyerOrder: "  ", sellerOrder: "", despatchAdvice: "" } });
    expect(xml).not.toMatch(/OrderReference|OrderReferencedDocument|DespatchDocumentReference|DespatchAdviceReferencedDocument/);
  });

  // XML 1.0 erlaubt keine Steuerzeichen außer Tab, LF und CR (W3C XML 1.0, Production [2] Char); die übrigen
  // Felder filtert withoutInvalidXmlChars, die Referenzen im CII setzt der Post-Processor danach ein
  it.each(FORMATS)("schreibt keine in XML verbotenen Steuerzeichen aus den Referenzen (%s)", async (format) => {
    const { xml } = await buildEInvoice({
      ...sampleDocument({ format }),
      references: { buyerOrder: "4500\u000712345", sellerOrder: "AN-2026\u0001-007", despatchAdvice: "LS-\u001B0815" },
    });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: Steuerzeichen sind hier gesucht
    expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    for (const value of ["450012345", "AN-2026-007", "LS-0815"]) expect(xml).toContain(`>${value}<`);
  });

  it("schreibt die Referenzen auch in Storno und Korrektur (Gutschrift)", async () => {
    const { xml } = await buildEInvoice({ ...sampleDocument({ kind: "storno", format: "xrechnung-ubl" }), references });
    expect(xml).toContain("<CreditNote ");
    expect(xml).toContain("<cbc:SalesOrderID>AN-2026-007</cbc:SalesOrderID>");
    expect(xml).toContain("<cbc:ID>LS-0815</cbc:ID>");
    const cii = await buildEInvoice({ ...sampleDocument({ kind: "korrektur", format: "zugferd" }), references });
    expect(cii.xml).toContain("<ram:IssuerAssignedID>4500012345</ram:IssuerAssignedID>");
    expect(cii.xml).toContain("<ram:IssuerAssignedID>LS-0815</ram:IssuerAssignedID>");
  });
});

describe("Referenzen im PDF", () => {
  it("zeigt gesetzte Referenzen im Kopfblock der Rechnung", () => {
    const data = pdfData({ ...sampleDocument(), references });
    expect(data.meta).toContainEqual({ label: "Ihre Bestellung", value: "4500012345" });
    expect(data.meta).toContainEqual({ label: "Unser Auftrag", value: "AN-2026-007", group: "referenz" });
    expect(data.meta).toContainEqual({ label: "Lieferschein", value: "LS-0815", group: "referenz" });
  });

  it("zeigt auf Englisch englische Bezeichnungen", () => {
    const data = pdfData({ ...sampleDocument(), language: "en", references });
    expect(data.meta).toContainEqual({ label: "Your order", value: "4500012345" });
    expect(data.meta).toContainEqual({ label: "Our order", value: "AN-2026-007", group: "referenz" });
    expect(data.meta).toContainEqual({ label: "Delivery note", value: "LS-0815", group: "referenz" });
  });

  // Steuerzeichen (etwa aus einer kopierten Bestellnummer) kann keine Schrift setzen; Typst bricht das PDF/A sonst ab
  it("lässt Steuerzeichen aus den Referenzen im Kopfblock weg", () => {
    const data = pdfData({ ...sampleDocument(), references: { buyerOrder: "4500\u000712345", sellerOrder: "\u0001", despatchAdvice: "LS-\u001B0815" } });
    expect(data.meta).toContainEqual({ label: "Ihre Bestellung", value: "450012345" });
    expect(data.meta).toContainEqual({ label: "Lieferschein", value: "LS-0815", group: "referenz" });
    expect(data.meta.map((m) => m.label)).not.toContain("Unser Auftrag");
  });

  it("setzt das PDF auch mit einer Vertragsnummer, die ein Steuerzeichen über U+007F enthält (#688)", async () => {
    const references: OrderReferences = { contract: "RV\u00967", project: "\u0085" };
    expect(pdfData({ ...sampleDocument(), references }).meta).toContainEqual({ label: "Vertrag", value: "RV7", group: "referenz" });
    const { xml, pdf } = await buildEInvoice({ ...sampleDocument({ format: "zugferd" }), references });
    expect(pdf.length).toBeGreaterThan(0);
    expect(xml).toContain("<ram:IssuerAssignedID>RV7</ram:IssuerAssignedID>");
    expect(xml).not.toContain("SpecifiedProcuringProject");
  });

  it("sieht ohne Referenzen aus wie bisher", () => {
    const doc = sampleDocument();
    expect(pdfData({ ...doc, references: { buyerOrder: "", sellerOrder: " " } }).meta).toEqual(pdfData(doc).meta);
  });

  const quote = {
    number: "AN-2026-007",
    issueDate: "2026-09-01",
    validUntil: "2026-10-01",
    seller: sampleSeller,
    buyer: sampleBuyer,
    lines: sampleDocument().lines,
    totals: sampleDocument().totals,
    references: { buyerOrder: "4500012345", despatchAdvice: "LS-0815" },
  };

  it("zeigt die Referenzen im Angebot und in der Auftragsbestätigung", () => {
    expect(quotePdfData(quote).meta).toContainEqual({ label: "Ihre Bestellung", value: "4500012345" });
    expect(confirmationPdfData(quote, "2026-09-05").meta).toContainEqual({ label: "Ihre Bestellung", value: "4500012345" });
    expect(quotePdfData(quote).meta).toContainEqual({ label: "Lieferschein", value: "LS-0815", group: "referenz" });
  });

  it("zeigt die Referenzen im Lieferschein", () => {
    const data = deliveryNotePdfData({
      reference: { kind: "rechnung", number: "2026-034", issueDate: "2026-10-02" },
      deliveryDate: "2026-09-30",
      date: "2026-10-02",
      seller: sampleSeller,
      buyer: sampleBuyer,
      lines: sampleDocument().lines,
      references: { buyerOrder: "4500012345", sellerOrder: "AN-2026-007" },
    });
    expect(data.meta).toContainEqual({ label: "Ihre Bestellung", value: "4500012345" });
    expect(data.meta).toContainEqual({ label: "Unser Auftrag", value: "AN-2026-007", group: "referenz" });
  });
});
