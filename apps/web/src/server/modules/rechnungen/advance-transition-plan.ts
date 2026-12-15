import { advanceBalanceDifference, type AdvanceBalanceChange, type InvoiceTotals, type Kontenrahmen } from "@haben/core";
import type { Db, Tx, schema } from "../../db/index.ts";
import { invoiceBookings } from "./invoice-booking-plan.ts";
type Invoice = typeof schema.invoices.$inferSelect;

/**
 * R 4.6 EStR: Alte Belege bleiben unverändert. Ab dem Bilanzbeginn ergänzt nur die Differenz zum bisherigen
 * Rechnungsplan die neue Bestandsabgrenzung; normale Zahlungs- und Steuerbuchungen bleiben an ihren vorhandenen Stellen.
 */
export async function legacyAdvanceBalancePlan(
  q: Db | Tx,
  original: Invoice,
  invoices: Invoice[],
  totals: Map<string, InvoiceTotals>,
  frame: Kontenrahmen,
  ideal: AdvanceBalanceChange[],
): Promise<AdvanceBalanceChange[]> {
  const legacy: AdvanceBalanceChange[] = [];
  const byId = new Map(invoices.map((i) => [i.id, i]));
  for (const invoice of invoices) {
    if (invoice.status !== "final") continue;
    legacy.push(
      ...(await invoiceBookings(q, invoice, totals.get(invoice.id)!, frame, original.taxDetails?.assetDisposal ?? false, byId.get(invoice.correctsId ?? ""))),
    );
  }
  return advanceBalanceDifference(legacy, ideal);
}
