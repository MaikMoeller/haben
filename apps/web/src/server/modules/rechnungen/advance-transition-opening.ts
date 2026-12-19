import { carriesForward, type Kontenrahmen } from "@haben/core";
import { and, eq, isNull, lt } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { loadAdvanceVatPlan } from "./advance-vat-plan.ts";
import { invoiceTaxReader } from "./invoice-tax.ts";

/** Derselbe additive Plan wie bei späteren Änderungen: sein Altbestand steht einmal in der geprüften Eröffnung. */
/** `year`: das Wirtschaftsjahr, ab dem bilanziert wird, `start` sein erster Tag */
export async function legacyAdvanceOpening(year: number, start: string, frame: Kontenrahmen, q: Db | Tx): Promise<Map<string, number>> {
  const originals = await q
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(
      and(
        eq(schema.invoices.status, "final"),
        eq(schema.invoices.kind, "rechnung"),
        eq(schema.invoices.advanceType, "anzahlung"),
        isNull(schema.invoices.advanceAccounting),
        isNull(schema.invoices.correctsId),
        lt(schema.invoices.issueDate, start),
      ),
    );
  const result = new Map<string, number>();
  const taxes = invoiceTaxReader(q);
  for (const original of originals) {
    const plan = await loadAdvanceVatPlan(original, q, taxes, year);
    for (const change of plan.balanceChanges) {
      if (change.date >= start) continue;
      for (const line of change.lines)
        if (carriesForward(frame, line.account)) result.set(line.account, (result.get(line.account) ?? 0) + line.debit - line.credit);
    }
  }
  return result;
}
