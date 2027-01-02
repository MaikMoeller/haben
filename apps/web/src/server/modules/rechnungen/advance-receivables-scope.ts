import { advanceInvoiceOrigin, gewinnermittlungAmTag, type DeferredInvoice, type Gewinnermittlungsbeginn } from "@haben/core";
import { sql } from "drizzle-orm";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import type { Db, Tx } from "../../db/index.ts";

/** Nur die betroffenen Familien samt Schlussbelegen laden, keine vollständige Rechnungshistorie je OPOS-Abfrage. */
export async function advanceScopeIds(q: Db | Tx, legacyBefore: string | null): Promise<string[]> {
  const rows = await q.execute<{ id: string }>(sql`with recursive scope(id) as (
  select i.id from invoices i where i.status='final' and ${invoiceNotWithdrawn(sql`i.id`)} and (
   i.advance_accounting='deferred' or (${legacyBefore !== null} and i.advance_type='anzahlung' and i.advance_accounting is null and i.issue_date < ${legacyBefore ?? "2000-01-01"}::date)
  )
  union
  select i.id from invoices i left join invoice_lines l on l.invoice_id=i.id
   join scope p on i.corrects_id=p.id or i.replaces_invoice_id=p.id or l.deduction_of=p.id
   where i.status='final'
 ) select id from scope`);
  return [...rows].map((r) => r.id);
}

/** Eine alte Schlussrechnung bleibt im bisherigen OPOS-Verfahren; sie belegt hier nur die Leistung der Anzahlung. */
export function advanceScope<T extends DeferredInvoice & { advanceAccounting: "deferred" | null }>(
  all: readonly T[],
  company: Gewinnermittlungsbeginn & { wirtschaftsjahrBeginn: number },
  legacyBefore: string | null,
  deductions: readonly { invoiceId: string; advanceId: string | null }[],
) {
  const byId = new Map(all.map((i) => [i.id, i]));
  const roots = new Set<string>();
  const legacyRoots = new Set<string>();
  for (const invoice of all) {
    const original = byId.get(advanceInvoiceOrigin(invoice, byId).id)!;
    if (original.advanceAccounting === "deferred" && gewinnermittlungAmTag(company, original.issueDate) === "bilanz") roots.add(original.id);
    if (legacyBefore !== null && original.advanceType === "anzahlung" && original.advanceAccounting === null && original.issueDate < legacyBefore) {
      roots.add(original.id);
      legacyRoots.add(original.id);
    }
  }
  const legacyFinals = new Set<string>();
  for (const d of deductions) {
    const original = byId.get(advanceInvoiceOrigin(byId.get(d.invoiceId)!, byId).id)!;
    if (roots.has(d.advanceId!)) roots.add(original.id);
    if (legacyRoots.has(d.advanceId!) && original.advanceAccounting === null) legacyFinals.add(original.id);
  }
  const invoices = all.filter((i) => roots.has(advanceInvoiceOrigin(i, byId).id));
  const finalMembers = new Set(invoices.filter((i) => legacyFinals.has(advanceInvoiceOrigin(i, byId).id)).map((i) => i.id));
  return { invoices, finalMembers, legacyFinals };
}
