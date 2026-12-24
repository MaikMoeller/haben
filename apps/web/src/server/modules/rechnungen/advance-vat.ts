import {
  advanceBalanceDifference,
  advanceReportingPosting,
  advanceUsesPayments,
  advanceVatDifference,
  folgeKost1,
  invoicePaymentPosting,
  type BasisPoints,
  type Kost1Betrag,
  type TaxShare,
  totalsFromTaxes,
} from "@haben/core";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { datevKostenstellenProblem, openBooks, post, type Posting } from "../buchhaltung/index.ts";
import { loadAdvanceVatPlan, ausAltenBuechern, refundOnly, type ManagedAdvancePlan } from "./advance-vat-plan.ts";
import { InvoiceError } from "./invoice-error.ts";
import { rechnungKost1Gewichte } from "./rechnung-kost1.ts";
import { invoiceTaxReader, zeilenZurRechnung } from "./invoice-tax.ts";

type Invoice = typeof schema.invoices.$inferSelect;

/** Betroffene Anzahlung oder die in einer Schlussrechnung abgezogenen neuen Anzahlungen. */
async function affectedAdvances(tx: Tx, invoiceId: string) {
  const [invoice] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  return invoice ? betroffeneAnzahlungen(tx, invoice) : [];
}

/** Wie affectedAdvances, auch für einen Beleg, den es noch nicht gibt (Buchungsvorschau, #3743) */
export async function betroffeneAnzahlungen(tx: Tx, invoice: Invoice) {
  const invoiceId = invoice.id;
  const original = await invoiceTaxReader(tx).original(invoice);
  // KU hat keine Anzahlungs-USt, benötigt bei GmbH/UG aber denselben Bilanzierungsanschluss.
  if (
    original.id &&
    (original.advanceType === "anzahlung" || (original.variant === null && (original.advanceAccounting === "deferred" || original.status === "draft")))
  )
    return [{ id: original.id }];
  const referenced = await tx
    .selectDistinct({ invoice: schema.invoices })
    .from(schema.invoiceLines)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.invoiceLines.deductionOf))
    .where(and(eq(schema.invoiceLines.invoiceId, invoiceId), eq(schema.invoices.advanceType, "anzahlung")));
  // Normale Buchungen, aber Storno oder Korrektur mit Rückgewährregel: Zahlung, Rückzahlung und Festschreiben der
  // Korrektur ändern, wie viel Steuer bis zur Rückzahlung gehalten wird (advance-vat-plan.ts, „refund“). Abgezogene
  // Anzahlungen einer Schlussrechnung bleiben daneben betroffen.
  const refund =
    original.id &&
    original.status === "final" &&
    !ausAltenBuechern(original as Invoice) &&
    refundOnly(original as Invoice) &&
    (invoice.kind !== "rechnung" || (await flaggedChain(tx, original.id)))
      ? [{ id: original.id }]
      : [];
  return [...referenced.map(({ invoice }) => invoice), ...refund];
}

async function flaggedChain(tx: Tx, originalId: string): Promise<boolean> {
  const rows = await tx.execute(sql`with recursive chain as (
    select id, reduction_rule from invoices where (corrects_id = ${originalId} or (variant is null and replaces_invoice_id = ${originalId})) and status = 'final'
    union select i.id, i.reduction_rule from invoices i join chain c on i.corrects_id = c.id or (i.variant is null and i.replaces_invoice_id = c.id)
      where i.status = 'final'
  ) select 1 from chain where reduction_rule is not null limit 1`);
  return [...rows].length > 0;
}

/** Eine Anzahlung kommt auch dann vor der Schlussrechnung, wenn diese die kleinere ID hat (wie bei lockInvoice). */
async function lockInvoiceRows(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const i = schema.invoices;
  await tx
    .select({ id: i.id })
    .from(i)
    .where(inArray(i.id, ids))
    .orderBy(sql`case when ${i.advanceType} = 'anzahlung' then 0 else 1 end`, asc(i.id))
    .for("update");
}

/** Vor dem ersten Audit-Schreibzugriff die betroffenen Originale für Anzahlung und Rückgewähr sperren. */
async function lockAdvanceVat(tx: Tx, invoiceId: string) {
  const originals = await affectedAdvances(tx, invoiceId);
  await lockInvoiceRows(
    tx,
    originals.map((original) => original.id),
  );
}

/**
 * Wie lockInvoice für mehrere Ziele. Alle Originale gemeinsam sperren (PostgreSQL 19, § 13.3.4 Deadlocks).
 * Ob eine Korrektur die Rückgewährregel auslöst, darf die Reihenfolge nicht ändern. Sie kann während des Wartens
 * hinzukommen oder noch aus der Zeit vor dem Kennzeichen stammen.
 */
export async function lockInvoices(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  const i = schema.invoices;
  const rows = await tx.select({ id: i.id, correctsId: i.correctsId }).from(i).where(inArray(i.id, ids));
  const originals = new Set(rows.map((row) => row.correctsId ?? row.id));
  const corrections = rows.filter((row) => row.correctsId).map((row) => row.id);
  for (const id of [...originals, ...corrections]) {
    for (const original of await affectedAdvances(tx, id)) originals.add(original.id);
  }
  await lockInvoiceRows(tx, [...originals]);
  await lockInvoiceRows(tx, corrections);
}

/** Ein gemeinsamer Rechnungslader hält Anzahlungsoriginale vor allen weiteren Schreibzugriffen gesperrt. */
export async function lockInvoice(tx: Tx, id: string) {
  await lockAdvanceVat(tx, id);
  const [invoice] = await tx.select().from(schema.invoices).where(eq(schema.invoices.id, id)).for("update");
  return invoice;
}

/**
 * Die Umbuchungen zwischen zwei Ständen des Plans, ohne zu buchen; null, wenn sich nichts ändert. Das Festschreiben bucht
 * sie, die Buchungsvorschau zeigt sie (#3743).
 */
export async function steuerUmbuchungen(
  tx: Tx,
  originalId: string,
  before: Pick<ManagedAdvancePlan, "postingChanges" | "balanceChanges">,
  after: ManagedAdvancePlan,
  gewichte: ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>,
): Promise<{ books: Awaited<ReturnType<typeof openBooks>>; postings: Posting[] } | null> {
  const changes = advanceVatDifference(before.postingChanges, after.postingChanges);
  const balanceChanges = advanceBalanceDifference(before.balanceChanges, after.balanceChanges).filter(
    (change) => !after.transitionStart || change.date >= after.transitionStart,
  );
  if (!changes.length && !balanceChanges.length) return null;
  const books = await openBooks(tx);
  const postings: Posting[] = [];
  const stand: TaxShare[] = before.postingChanges.flatMap((change) => change.shares);
  for (const { date, shares } of changes) {
    const kost1 = gewichte.size > 0 ? folgeKost1(gewichte, stand, shares) : undefined;
    stand.push(...shares);
    const lines = advanceUsesPayments(after.original.taxTreatment)
      ? await zeilenZurRechnung(
          tx,
          after.original,
          invoicePaymentPosting(totalsFromTaxes(shares), 0, books.kontenrahmen, "ist", shares, after.original.taxTreatment, kost1),
        )
      : advanceReportingPosting(shares, books.kontenrahmen, after.original.taxTreatment, kost1);
    if (!lines.length) continue;
    postings.push({
      date,
      description: after.kind === "refund" ? `Umsatzsteuer bis zur Rückzahlung ${after.original.number}` : `Umsatzsteuer Anzahlung ${after.original.number}`,
      sourceType: "invoice",
      sourceId: originalId,
      // Nur Steuerumbuchung, Bank/Kasse und Forderung bleiben in der normalen Zahlungsbuchung.
      lines,
    });
  }
  const { kind, variant, advanceType, number } = after.original;
  const balanceDescription =
    kind === "rechnung" && variant === null && advanceType === null ? `Erlösabgrenzung Rechnung ${number}` : `Bilanzierung Anzahlung ${number}`;
  for (const { date, lines } of balanceChanges) {
    const problem = datevKostenstellenProblem(books, { date, lines, description: balanceDescription });
    if (problem) throw new InvoiceError(problem);
    postings.push({ date, description: balanceDescription, sourceType: "invoice", sourceId: originalId, lines });
  }
  return { books, postings };
}

/**
 * Persistenz von Zahlung, Ausbuchung und Festschreibung: dieselbe Nebenbuchrechnung vor und nach der Änderung.
 * Keine Rückrechnung aus Kontenrollen und keine zweite Formel. Die Rechnungssperre hält beide Stände zusammen;
 * bei einem Fehler rollen Quelldatensatz, normale Buchung und Steuerumbuchung gemeinsam zurück.
 */
export async function withAdvanceVatChange<T>(
  tx: Tx,
  invoiceId: string | null,
  work: () => Promise<T>,
  /** Beim Festschreiben: die Erlöse je Satz und KOST1, solange die Buchung der Rechnung noch nicht im Journal steht (#484) */
  erloese?: ReadonlyMap<BasisPoints, readonly Kost1Betrag[]>,
): Promise<T> {
  if (!invoiceId) return work();
  await lockAdvanceVat(tx, invoiceId);
  const originals = await affectedAdvances(tx, invoiceId);
  const before = await Promise.all(originals.map((original) => loadAdvanceVatPlan(original, tx)));
  const result = await work();
  for (const [i, original] of originals.entries()) {
    const after = await loadAdvanceVatPlan(original, tx);
    // KOST1 der Steuer und Meldebasis folgt den Erlösen der Rechnung (#484); bis dahin Gebuchtes ist der Stand davor
    const gewichte = erloese && erloese.size > 0 && original.id === invoiceId ? erloese : await rechnungKost1Gewichte(tx, original.id);
    const umbuchungen = await steuerUmbuchungen(tx, original.id, before[i]!, after, gewichte);
    if (!umbuchungen) continue;
    for (const posting of umbuchungen.postings) await post(tx, umbuchungen.books, posting);
  }
  return result;
}
