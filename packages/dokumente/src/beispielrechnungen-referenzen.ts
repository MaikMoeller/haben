// Beispielrechnungen mit Referenzen (BT-11 bis BT-19, #389 und #688); Teil von BEISPIELRECHNUNGEN
import { UNTERLAGEN_ZWEI } from "./beispielrechnungen-unterlagen.ts";
import { ALLE_REFERENZEN, orderReferences, sampleDocument } from "./samples.ts";
import type { InvoiceDocument } from "./types.ts";

export const REFERENZEN: Record<string, InvoiceDocument> = Object.fromEntries(
  (["zugferd", "xrechnung-cii", "xrechnung-ubl"] as const).flatMap((format) => [
    // BT-16 mit Lieferdatum und ohne
    [`referenzen-${format}`, { ...sampleDocument({ format }), references: orderReferences }],
    [`referenzen-lieferdatum-${format}`, { ...sampleDocument({ format }), serviceFrom: "2026-09-30", serviceTo: "2026-09-30", references: orderReferences }],
    // Ohne Bestellnummer: im UBL „NA“ in cac:OrderReference/cbc:ID, im CII kein BT-13
    [`referenzen-ohne-bestellung-${format}`, { ...sampleDocument({ format }), references: { sellerOrder: "AN-2026-007" } }],
    [`referenzen-storno-${format}`, { ...sampleDocument({ kind: "storno", format }), references: orderReferences }],
    [`referenzen-alle-${format}`, { ...sampleDocument({ format }), references: ALLE_REFERENZEN }],
    [`referenzen-alle-storno-${format}`, { ...sampleDocument({ kind: "storno", format }), references: ALLE_REFERENZEN }],
    // Unterlagen (BG-24) teilen sich das Element mit Ausschreibung und Abrechnungsobjekt
    [`referenzen-alle-unterlagen-${format}`, { ...sampleDocument({ format }), references: ALLE_REFERENZEN, supportingDocuments: UNTERLAGEN_ZWEI }],
    [`referenzen-objekt-ohne-schema-${format}`, { ...sampleDocument({ format }), references: { invoicedObject: "MIETE-7" } }],
  ]),
);
