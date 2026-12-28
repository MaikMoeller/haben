import { arbeitsanteilColumns, discountColumns } from "@haben/core";
import { lineLayout } from "./draft-line.ts";
import type { LineInput } from "./draft-schema.ts";
import type { Invoice } from "./invoices.ts";

/** Zeilen für invoice_lines aus den Positionen eines Entwurfs und ihrem berechneten Netto */
export function lineRows(invoice: Pick<Invoice, "id" | "orderConfirmationId" | "kind">, lines: LineInput[], lineNets: number[]) {
  // Den Bezug behalten die Rechnung zur Bestätigung oder ihren Lieferscheinen (#3546) und eine Korrektur, die ihn mindert
  // (#3845); Kopie und Storno nicht
  const withConfirmation = (line: LineInput) =>
    invoice.kind === "korrektur" || (invoice.kind === "rechnung" && (invoice.orderConfirmationId !== null || Boolean(line.deliveryNoteId)));
  return lines.map((line, index) => ({
    invoiceId: invoice.id,
    position: index + 1,
    description: line.description,
    detail: line.detail?.trim() ?? "",
    itemNumber: line.itemNumber?.trim() ?? "",
    quantity: line.quantity,
    unit: line.unit,
    unitPrice: line.unitPrice,
    taxRate: line.taxRate,
    net: lineNets[index]!,
    deductionOf: line.deductionOf ?? null,
    kost1Id: line.kost1Id ?? null,
    kost2Id: line.kost2Id ?? null,
    ownAccountId: line.kaution ? null : (line.ownAccountId ?? null),
    ...discountColumns(line.discount),
    arbeitskosten: line.arbeitskosten ?? false,
    ...arbeitsanteilColumns(line.arbeitsanteil),
    ...lineLayout(line),
    confirmationPosition: withConfirmation(line) ? (line.confirmationPosition ?? null) : null,
    deliveryNoteId: line.deliveryNoteId ?? null,
    kaution: line.kaution || null,
  }));
}
