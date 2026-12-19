import { advanceScope, advanceScopeIds } from "./advance-receivables-scope.ts";
import { advanceReceivables, gewinnermittlungAmTag, type DeferredSettlement, wirtschaftsjahr } from "@haben/core";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { advancePayments } from "./advance-payments.ts";

/** Nur der Nettoanteil der Zahlung erhöht vor Leistung die erhaltenen Anzahlungen. */
async function settlementsAt(ids: string[], cutoff: string, q: Db | Tx): Promise<DeferredSettlement[]> {
  const payments = await advancePayments(ids, q, { cutoff });
  return payments.map(({ invoiceId, date, amount, kind, shares }) => ({
    invoiceId,
    date,
    amount,
    kind: kind === "payment" ? "payment" : "writeOff",
    net: shares.reduce((sum, share) => sum + share.base, 0),
  }));
}

/** Nur der additive Bilanzweg; Quelle für OPOS, Journalgegenprobe und Restlaufzeiten. */
export async function advanceReceivablesAt(cutoff: string, q: Db | Tx = db, includeTransitions = true) {
  const [company] = await q
    .select({
      rechtsform: schema.company.rechtsform,
      bilanzAbJahr: schema.company.bilanzAbJahr,
      bilanzEinstieg: schema.company.bilanzEinstieg,
      wirtschaftsjahrBeginn: schema.company.wirtschaftsjahrBeginn,
    })
    .from(schema.company)
    .where(eq(schema.company.id, 1));
  if (!company || gewinnermittlungAmTag(company, cutoff) !== "bilanz") return advanceReceivables([], [], [], cutoff);
  const legacyBefore =
    includeTransitions && company.bilanzEinstieg === "wechsel" && company.bilanzAbJahr !== null
      ? wirtschaftsjahr(company.bilanzAbJahr, { beginnMonat: company.wirtschaftsjahrBeginn })!.von
      : null;
  const scope = await advanceScopeIds(q, legacyBefore);
  if (!scope.length) return advanceReceivables([], [], [], cutoff);
  const i = schema.invoices;
  const rows = await q
    .select({
      id: i.id,
      correctsId: i.correctsId,
      replacesInvoiceId: i.replacesInvoiceId,
      kind: i.kind,
      variant: i.variant,
      advanceType: i.advanceType,
      advanceAccounting: i.advanceAccounting,
      number: sql<string>`coalesce(${i.number},'')`,
      party: sql<string>`coalesce(${i.buyer}->>'name',${schema.contacts.name},'–')`,
      issueDate: i.issueDate,
      dueDate: i.dueDate,
      serviceFrom: i.serviceFrom,
      serviceTo: i.serviceTo,
      serviceDate: i.serviceDate,
      gross: i.gross,
    })
    .from(i)
    .leftJoin(schema.contacts, eq(schema.contacts.id, i.contactId))
    .where(inArray(i.id, scope))
    .orderBy(asc(i.createdAt), asc(i.id));
  const alle = rows.map(({ serviceDate, serviceTo, serviceFrom, ...invoice }) => ({
    ...invoice,
    performanceDate: serviceDate ?? serviceTo ?? serviceFrom ?? invoice.issueDate,
  }));
  const deductions = await q
    .select({ invoiceId: schema.invoiceLines.invoiceId, advanceId: schema.invoiceLines.deductionOf })
    .from(schema.invoiceLines)
    .where(and(inArray(schema.invoiceLines.invoiceId, scope), isNotNull(schema.invoiceLines.deductionOf)));
  const { invoices, finalMembers, legacyFinals } = advanceScope(alle, company, legacyBefore, deductions);
  const ids = invoices.map((i) => i.id);
  if (!ids.length) return advanceReceivables([], [], [], cutoff);
  const settled = await settlementsAt(ids, cutoff, q);
  const deducts = deductions.map((d) => ({ ...d, advanceId: d.advanceId! }));
  const stand = advanceReceivables(invoices, settled, deducts, cutoff);
  if (!legacyFinals.size) return stand;
  // Der bestehende Rechnungslader übernimmt alte Schlussbelege samt Storno-Erstattungen. Keine zweite OPOS-Kette daraus machen.
  const finals = advanceReceivables(
    invoices.filter((i) => finalMembers.has(i.id)),
    settled,
    deducts,
    cutoff,
  );
  return {
    ...stand,
    invoiceIds: stand.invoiceIds.filter((id) => !finalMembers.has(id)),
    positions: stand.positions.filter((p) => !legacyFinals.has(p.originId)),
    receivables: stand.receivables - finals.receivables,
    requests: stand.requests - finals.requests,
    unbilled: stand.unbilled - finals.unbilled,
    netAdvances: stand.netAdvances - finals.netAdvances,
  };
}
