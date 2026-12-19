import { advanceBalanceDifference, wirtschaftsjahr, type AdvanceBalanceChange, type InvoiceTotals, type Kontenrahmen } from "@haben/core";
import { eq } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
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

/** Firma und Wechsel zur Bilanz: Jahr und erster Tag des Wirtschaftsjahres, ab dem bilanziert wird (#2880) */
export async function bilanzWechsel(q: Db | Tx, previewYear?: number) {
  const [company] = await q
    .select({
      kontenrahmen: schema.company.kontenrahmen,
      rechtsform: schema.company.rechtsform,
      bilanzAbJahr: schema.company.bilanzAbJahr,
      bilanzEinstieg: schema.company.bilanzEinstieg,
      wirtschaftsjahrBeginn: schema.company.wirtschaftsjahrBeginn,
    })
    .from(schema.company)
    .where(eq(schema.company.id, 1));
  const transitionYear = previewYear ?? (company?.bilanzEinstieg === "wechsel" ? company.bilanzAbJahr : null);
  return {
    company,
    transitionYear,
    transitionStart: transitionYear ? wirtschaftsjahr(transitionYear, { beginnMonat: company!.wirtschaftsjahrBeginn })!.von : "",
  };
}
