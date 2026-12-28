// Gutschrift (§ 14 Abs. 2 Satz 5 UStG): Der Kunde schreibt die Rechnung (#1208); Teil von BEISPIELRECHNUNGEN
import { sampleDocument, sampleSeller, zeroRateLines } from "./samples.ts";
import type { InvoiceDocument, InvoiceFormat, Seller } from "./types.ts";

/** Wer leistet und das Geld bekommt; auf dem Blatt der Empfänger, in der E-Rechnung der Verkäufer */
const leistender: Seller = {
  name: "Studio Beispiel",
  strasse: "Musterweg 7",
  plz: "50667",
  ort: "Köln",
  land: "DE",
  email: "studio@beispiel.example",
  steuernummer: "214/5678/1230",
  ustId: "DE987654321",
  iban: "DE02120300000000202051",
};

/** Die eigene Firma ist Käufer und schreibt den Beleg; ihr Briefkopf steht auf dem Blatt */
const kaeufer = {
  name: sampleSeller.name,
  strasse: sampleSeller.strasse,
  plz: sampleSeller.plz,
  ort: sampleSeller.ort,
  land: sampleSeller.land,
  email: sampleSeller.email,
  ustId: sampleSeller.ustId!,
};

export function sampleSelfBilling(format: InvoiceFormat = "zugferd"): InvoiceDocument {
  return { ...sampleDocument({ format, number: "GS-2026-001", buyer: kaeufer }), seller: leistender, selfBilledBy: sampleSeller };
}

/** Der Leistende ist Kleinunternehmer (§ 19 UStG) und hat nur eine Steuernummer */
export function sampleSelfBillingSmallBusiness(format: InvoiceFormat = "zugferd"): InvoiceDocument {
  const { ustId: _ustId, ...seller } = leistender;
  return {
    ...sampleDocument({ format, number: "GS-2026-002", buyer: kaeufer, lines: zeroRateLines, taxTreatment: "kleinunternehmer" }),
    seller,
    selfBilledBy: sampleSeller,
  };
}

export const GUTSCHRIFTEN: Record<string, InvoiceDocument> = Object.fromEntries(
  (["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const).flatMap((format) => {
    // XRechnung verlangt das Telefon des Verkäufers (BR-DE-6)
    const mitTelefon = (doc: InvoiceDocument) => ({ ...doc, seller: { ...doc.seller, telefon: "+49 221 1234567" } });
    return [
      [`gutschrift-${format}`, mitTelefon(sampleSelfBilling(format))],
      [`gutschrift-kleinunternehmer-${format}`, mitTelefon(sampleSelfBillingSmallBusiness(format))],
    ];
  }),
);
