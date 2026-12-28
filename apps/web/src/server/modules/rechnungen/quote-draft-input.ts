import { arbeitskostenFelder, discountFromColumns, type UnitLabel } from "@haben/core";
import { lineLayout } from "./draft-line.ts";
import { lineDiscountOf } from "./invoice-document.ts";
import { lineImage } from "./quote-images.ts";
import type { Quote, QuoteDraftInput, QuoteLine } from "./quote-draft-schema.ts";

/** Position des Angebots als Eingabe für eine Rechnung, mit Rabatt und Gliederung */
export const positionAus = (line: Omit<QuoteLine, "net">) => ({
  description: line.description,
  detail: line.detail,
  itemNumber: line.itemNumber,
  quantity: line.quantity,
  unit: line.unit as UnitLabel,
  unitPrice: line.unitPrice,
  taxRate: line.taxRate as 1900 | 700 | 0,
  ...lineDiscountOf(line),
  ...arbeitskostenFelder(line),
  ...lineLayout(line),
});

/** Dieselbe Position für ein Angebot: dazu optional oder Alternative und das Bild des Artikels (#3342) */
export const angebotspositionAus = (line: QuoteLine) => ({ ...positionAus(line), kind: line.kind, ...lineImage(line) });

/**
 * Eingabe des Editors aus einem gespeicherten Angebotsentwurf, wie die Seite /angebote/$id sie aufbaut. Grundlage für
 * Änderungen über die REST-API: Was ein Aufruf nicht nennt, bleibt wie gespeichert, auch Rabatte und Zahlungsplan, die
 * die API selbst nicht setzt.
 */
export function quoteDraftInputOf(quote: Quote, lines: QuoteLine[]): QuoteDraftInput {
  return {
    contactId: quote.contactId,
    contactPersonId: quote.contactPersonId,
    bankverbindungId: quote.bankverbindungId,
    letterheadProfileId: quote.letterheadProfileId,
    issueDate: quote.issueDate,
    validUntil: quote.validUntil,
    serviceFrom: quote.serviceFrom,
    serviceTo: quote.serviceTo,
    intro: quote.intro,
    note: quote.note,
    buyerOrderReference: quote.buyerOrderReference,
    sellerOrderReference: quote.sellerOrderReference,
    despatchAdviceReference: quote.despatchAdviceReference,
    taxTreatment: quote.taxTreatment,
    exemptionReason: quote.exemptionReason,
    taxDetails: quote.taxDetails,
    priceMode: quote.priceMode,
    groupedNumbering: quote.groupedNumbering,
    deliveryAddress: quote.deliveryAddress,
    language: quote.language,
    currency: quote.currency,
    discount: discountFromColumns(quote.discountPercent, quote.discountAmount),
    paymentPlan: quote.paymentPlan,
    paymentPlanInConfirmation: quote.paymentPlanInConfirmation,
    lines: lines.map(angebotspositionAus),
  };
}
