import { describe, expect, it } from "vitest";
import { sampleSelfBilling, sampleSelfBillingSmallBusiness } from "./beispielrechnungen-gutschrift.ts";
import { sampleSeller } from "./samples.ts";
import { selfBillingPdfData } from "./self-billing.ts";
import { buildEInvoice, toEInvoiceData } from "./xml.ts";

/*
 * Gutschrift nach § 14 Abs. 2 Satz 5 UStG (#1208): Der Leistungsempfänger schreibt die Rechnung. In der E-Rechnung bleibt
 * der Leistende Verkäufer (BG-4), auf dem Blatt ist er der Empfänger; Briefkopf und Fuß sind die des Ausstellers.
 */
describe("Gutschrift", () => {
  const meta = (doc = sampleSelfBilling()) => Object.fromEntries(selfBillingPdfData(doc).meta.map((m) => [m.label, m.value]));

  it("trägt in der E-Rechnung den Typ 389 (UNTDID 1001, Self-billed invoice) und den Leistenden als Verkäufer", () => {
    const data = toEInvoiceData(sampleSelfBilling());
    expect(data["cbc:InvoiceTypeCode"]).toBe("389");
    const seller = data["cac:AccountingSupplierParty"]["cac:Party"];
    expect(seller["cac:PartyLegalEntity"]["cbc:RegistrationName"]).toBe("Studio Beispiel");
    expect(seller["cac:PartyTaxScheme"]).toEqual([
      { "cbc:CompanyID": "DE987654321", "cac:TaxScheme": { "cbc:ID": "VAT" } },
      { "cbc:CompanyID": "214/5678/1230", "cac:TaxScheme": { "cbc:ID": "FC" } },
    ]);
    expect(data["cac:AccountingCustomerParty"]["cac:Party"]["cac:PartyLegalEntity"]["cbc:RegistrationName"]).toBe(sampleSeller.name);
    // Gezahlt wird an den Leistenden
    expect(data["cac:PaymentMeans"]).toMatchObject([{ "cac:PayeeFinancialAccount": { "cbc:ID": "DE02120300000000202051", "cbc:Name": "Studio Beispiel" } }]);
  });

  it("heißt auf dem Blatt „Gutschrift“ (§ 14 Abs. 4 Satz 1 Nr. 10 UStG) und geht an den Leistenden", () => {
    const data = selfBillingPdfData(sampleSelfBilling());
    expect(data.title).toBe("Gutschrift");
    expect(data.docTitle).toBe("Gutschrift GS-2026-001");
    expect(data.recipient).toEqual(["Studio Beispiel", "Musterweg 7", "50667 Köln"]);
    expect(data.senderLine).toContain(sampleSeller.name);
    expect(data.author).toBe(sampleSeller.name);
  });

  it("nennt Steuernummer und USt-IdNr. des Leistenden (§ 14 Abs. 4 Satz 1 Nr. 2 UStG)", () => {
    expect(meta()).toMatchObject({ Gutschriftsnummer: "GS-2026-001", "Ihre Steuernummer": "214/5678/1230", "Ihre USt-IdNr.": "DE987654321" });
    expect(meta(sampleSelfBillingSmallBusiness())).not.toHaveProperty("Ihre USt-IdNr.");
  });

  it("sagt, dass der Aussteller zahlt, ohne eigene Bankverbindung und GiroCode", () => {
    const data = selfBillingPdfData(sampleSelfBilling());
    expect(data.payment).toBe("Den Betrag überweisen wir bis zum 16.10.2026 auf Ihr Konto IBAN DE02 1203 0000 0000 2020 51.");
    expect(data.qr).toBeNull();
    expect(JSON.stringify(data.footer)).not.toContain("IBAN");
  });

  it("nennt BIC und abweichenden Kontoinhaber auf dem Blatt wie in der E-Rechnung (BT-85, BT-86)", () => {
    const doc = sampleSelfBilling();
    const data = selfBillingPdfData({ ...doc, seller: { ...doc.seller, bic: "BYLADEM1001", kontoinhaber: "Alex Beispiel" } });
    expect(data.payment).toContain("IBAN DE02 1203 0000 0000 2020 51 (BIC BYLADEM1001, Kontoinhaber: Alex Beispiel).");
  });

  it("weist für einen Kleinunternehmer keine Umsatzsteuer aus und nennt die Befreiung (§ 34a Satz 1 Nr. 5 UStDV)", () => {
    const data = selfBillingPdfData(sampleSelfBillingSmallBusiness());
    expect(data.taxNote).toContain("§ 19 UStG");
    expect(JSON.stringify(data.totals)).not.toContain("Umsatzsteuer");
  });

  it("setzt das Blatt der Gutschrift in das ZUGFeRD-PDF", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const { pdf } = await buildEInvoice(sampleSelfBilling());
    expect((await PDFDocument.load(pdf, { updateMetadata: false })).getTitle()).toBe("Gutschrift GS-2026-001");
  });
});
