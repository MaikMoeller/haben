// Beispielrechnungen mit Anhängen als rechnungsbegründende Unterlagen (BG-24, #1279); Teil von BEISPIELRECHNUNGEN
import { sampleDocument } from "./samples.ts";
import type { InvoiceDocument } from "./types.ts";

/** Kleinstes PDF als Inhalt einer rechnungsbegründenden Unterlage; geprüft wird im XML nur die Einbettung */
const UNTERLAGE_PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n");

/** Zwei Anhänge: Stundennachweis und ein Anhang von Hand */
export const UNTERLAGEN_ZWEI: NonNullable<InvoiceDocument["supportingDocuments"]> = [
  { id: "Anlage 1", description: "Stundennachweis", filename: "Stundennachweis 2026-034.pdf", mimeCode: "application/pdf", content: UNTERLAGE_PDF },
  { id: "Anlage 2", description: "Abnahmeprotokoll", filename: "Abnahmeprotokoll.pdf", mimeCode: "application/pdf", content: UNTERLAGE_PDF },
];

/**
 * In allen drei Formaten. Angenommen; ab zwei Unterlagen in CII (ZUGFeRD und XRechnung) mit den Warnungen CII-SR-475/476, weil
 * die CEN-Regel 1.3.16 über alle Unterlagen zählt (eInvoicing-EN16931#508), in UBL ohne Warnung
 */
export const UNTERLAGEN: Record<string, InvoiceDocument> = Object.fromEntries(
  (["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const).map((format) => [
    `unterlagen-${format}`,
    { ...sampleDocument({ format }), supportingDocuments: UNTERLAGEN_ZWEI },
  ]),
);
