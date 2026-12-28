import { arbeitskostenImBeleg, orderRateAmounts, planSchedule, type UnitLabel } from "@haben/core";
import type { Buyer, Letterhead, QuoteDocument, Seller } from "@haben/dokumente";
import { db } from "../../db/index.ts";
import { documentDeliveryAddress } from "./delivery-address.ts";
import type { PreviewInput } from "./document-preview.ts";
import { lineLayoutOf } from "./invoice-document.ts";
import { documentReferences, referenceColumns } from "./order-references.ts";
import { quoteCalculation } from "./quote-calculation.ts";
import { withLineImages } from "./quote-images.ts";
import { outgoingTaxColumns } from "./tax-details.ts";

/** Das Angebot aus dem Stand des Formulars, mit den sichtbaren Bildern der Artikel (#3342) */
export async function quotePreviewDocument(input: PreviewInput, seller: Seller, buyer: Buyer, letterhead: Letterhead): Promise<QuoteDocument> {
  const { exemptionReason } = outgoingTaxColumns(input);
  const lines = input.lines.map((line, index) => ({ ...line, position: index + 1 }));
  const calc = quoteCalculation(lines, input.priceMode, input.discount);
  const paymentPlan = input.plan.length > 0 ? planSchedule(input.plan, orderRateAmounts(calc.totals, input.priceMode), input.priceMode) : [];
  const doc: QuoteDocument = {
    ...letterhead,
    number: input.number,
    issueDate: input.issueDate,
    validUntil: input.validUntil || input.issueDate,
    ...(input.serviceFrom ? { serviceFrom: input.serviceFrom } : {}),
    ...(input.serviceTo ? { serviceTo: input.serviceTo } : {}),
    seller,
    buyer,
    lines: lines.map((line, index) => ({
      position: line.position,
      description: line.description,
      ...(line.detail ? { detail: line.detail } : {}),
      ...(line.itemNumber ? { itemNumber: line.itemNumber } : {}),
      quantity: line.quantity,
      unit: line.unit as UnitLabel,
      unitPrice: line.unitPrice,
      taxRate: line.taxRate,
      net: calc.lineNets[index]!,
      ...(line.discount ? { discount: line.discount } : {}),
      ...(line.kind ? { kind: line.kind } : {}),
      ...arbeitskostenImBeleg(line),
      ...lineLayoutOf(line),
    })),
    totals: calc.totals,
    ...(input.discount ? { discount: input.discount } : {}),
    ...(paymentPlan.length > 0 ? { paymentPlan } : {}),
    ...(input.intro ? { intro: input.intro } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...documentReferences(referenceColumns(input)),
    ...documentDeliveryAddress(input),
    // Die Standardbehandlung fehlt im Dokument (fehlt = regulär, InvoiceDocument.taxTreatment)
    ...(input.taxTreatment !== "regulaer" ? { taxTreatment: input.taxTreatment } : {}),
    ...(exemptionReason ? { exemptionReason } : {}),
    ...(input.priceMode === "brutto" ? { priceMode: input.priceMode } : {}),
    ...(input.groupedNumbering ? { groupedNumbering: true } : {}),
    language: input.language,
    currency: input.currency,
  };
  return withLineImages(db, doc, input.lines);
}
