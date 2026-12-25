import { recordedTaxShares } from "@haben/core";
import { and, eq, gte, lt, notInArray, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { invoiceTotalsById, mixNachVerrechnungen } from "../rechnungen/index.ts";
import { AUCH_BEI_IST_NACH_RECHNUNG, rechnungsModus, type VatFiguresContext } from "./umsatz-quellen-kontext.ts";
import type { RevenueSource } from "./vat-figures.ts";

/** Anzahlungen: die Anteile jeder Änderung des Plans, die in den Zeitraum fällt */
export function anzahlungsQuellen(advances: Awaited<ReturnType<VatFiguresContext["advancePlans"]>>, start: string, end: string): RevenueSource[] {
  const revenue: RevenueSource[] = [];
  for (const { original, changes } of advances)
    for (const change of changes) {
      if (change.date < start || change.date >= end) continue;
      const beleg = change.lieferbeleg ?? original;
      for (const share of change.shares)
        revenue.push({
          type: "invoice",
          date: change.date,
          invoiceId: beleg.id,
          number: beleg.number ?? "",
          customer: beleg.buyer?.name ?? "",
          treatment: original.taxTreatment,
          exemptionReason: original.exemptionReason,
          ...share,
        });
    }
  return revenue;
}

/** Zugeordnete Zahlungseingänge auf Rechnungen im Zeitraum, am Tag der Zuordnung */
async function zuordnungenImZeitraum(q: Db | Tx, start: string, end: string) {
  // Tag der Zuordnung: die Gegenzeile einer Aufhebung wirkt an ihrem eigenen Tag (#782), sonst am Buchungsdatum
  const zuordnungstag = sql<string>`coalesce(${schema.allocations.date}, ${schema.bankTransactions.bookingDate})`;
  return q
    .select({
      date: zuordnungstag,
      amount: schema.allocations.amount,
      taxShares: schema.allocations.taxShares,
      taxSharesInvoiceId: schema.allocations.taxSharesInvoiceId,
      invoiceId: schema.invoices.id,
      issueDate: schema.invoices.issueDate,
      correctsId: schema.invoices.correctsId,
      advanceType: schema.invoices.advanceType,
      variant: schema.invoices.variant,
      serviceFrom: schema.invoices.serviceFrom,
      serviceTo: schema.invoices.serviceTo,
      number: schema.invoices.number,
      buyer: schema.invoices.buyer,
      treatment: schema.invoices.taxTreatment,
      exemptionReason: schema.invoices.exemptionReason,
    })
    .from(schema.allocations)
    .innerJoin(schema.bankTransactions, eq(schema.bankTransactions.id, schema.allocations.transactionId))
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.allocations.invoiceId))
    .where(
      and(
        eq(schema.allocations.kind, "invoice"),
        gte(zuordnungstag, start),
        lt(zuordnungstag, end),
        // Reverse Charge, innergemeinschaftliche Lieferung und Drittland zählen unabhängig von der Zahlung, auch bei Ist (siehe AUCH_BEI_IST_NACH_RECHNUNG)
        notInArray(schema.invoices.taxTreatment, [...AUCH_BEI_IST_NACH_RECHNUNG]),
      ),
    );
}

/**
 * Mit der Zahlung als Kursdifferenz ausgebuchter Rest: die Steuer darauf wird mit der Zahlung fällig, in voller Höhe
 * der Rechnung (umgerechnet mit deren Kurs), wie im Journal (exchangeDifferencePosting)
 */
async function kursdifferenzenImZeitraum(q: Db | Tx, start: string, end: string) {
  return q
    .select({
      date: schema.writeOffs.date,
      amount: schema.writeOffs.amount,
      taxShares: schema.writeOffs.taxShares,
      taxSharesInvoiceId: schema.writeOffs.taxSharesInvoiceId,
      invoiceId: schema.invoices.id,
      issueDate: schema.invoices.issueDate,
      correctsId: schema.invoices.correctsId,
      advanceType: schema.invoices.advanceType,
      variant: schema.invoices.variant,
      serviceFrom: schema.invoices.serviceFrom,
      serviceTo: schema.invoices.serviceTo,
      number: schema.invoices.number,
      buyer: schema.invoices.buyer,
      treatment: schema.invoices.taxTreatment,
      exemptionReason: schema.invoices.exemptionReason,
    })
    .from(schema.writeOffs)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.writeOffs.invoiceId))
    .where(
      and(
        eq(schema.writeOffs.kind, "kursdifferenz"),
        gte(schema.writeOffs.date, start),
        lt(schema.writeOffs.date, end),
        notInArray(schema.invoices.taxTreatment, [...AUCH_BEI_IST_NACH_RECHNUNG]),
      ),
    );
}

/** Bareinnahmen auf Rechnungen im Kassenbuch (samt Storno): wie eine Zahlung über die Bank, am Tag der Bareinnahme */
async function bareinnahmenAufRechnungen(q: Db | Tx, start: string, end: string) {
  return q
    .select({
      date: schema.cashEntries.date,
      amount: schema.cashEntries.amount,
      taxShares: schema.cashEntries.taxShares,
      taxSharesInvoiceId: schema.cashEntries.taxSharesInvoiceId,
      invoiceId: schema.invoices.id,
      issueDate: schema.invoices.issueDate,
      correctsId: schema.invoices.correctsId,
      advanceType: schema.invoices.advanceType,
      variant: schema.invoices.variant,
      serviceFrom: schema.invoices.serviceFrom,
      serviceTo: schema.invoices.serviceTo,
      number: schema.invoices.number,
      buyer: schema.invoices.buyer,
      treatment: schema.invoices.taxTreatment,
      exemptionReason: schema.invoices.exemptionReason,
    })
    .from(schema.cashEntries)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.cashEntries.invoiceId))
    .where(
      and(gte(schema.cashEntries.date, start), lt(schema.cashEntries.date, end), notInArray(schema.invoices.taxTreatment, [...AUCH_BEI_IST_NACH_RECHNUNG])),
    );
}

/**
 * Zahlungen bei Ist-Versteuerung: Zuordnungen, Kursdifferenzen und Bareinnahmen auf Rechnungen, je Steuersatz anteilig zum
 * gezahlten Betrag. Anzahlungsrechnungen (`advanceIds`) und Rechnungen, für die Soll gilt, fehlen hier.
 */
export async function zahlungsQuellenBeiIst(
  q: Db | Tx,
  context: VatFiguresContext,
  start: string,
  end: string,
  advanceIds: Set<string>,
): Promise<RevenueSource[]> {
  const revenue: RevenueSource[] = [];
  const payments = await zuordnungenImZeitraum(q, start, end);
  const differences = await kursdifferenzenImZeitraum(q, start, end);
  const cash = await bareinnahmenAufRechnungen(q, start, end);
  payments.push(...differences, ...cash);
  const totals = await invoiceTotalsById([...new Set(payments.map((p) => p.invoiceId))], q);
  // Nach einer Verrechnung trägt die Zahlung nur noch die Sätze, die die Rechnung nach der Korrektur hat (#877, Befund 2).
  // Sonst rechnet die Voranmeldung aus den Nebenbüchern den zurückgenommenen Satz wieder mit.
  const mix = await mixNachVerrechnungen(totals, q);
  await context.taxes.preload(payments.map((p) => p.invoiceId));
  for (const p of payments) {
    if (advanceIds.has(p.invoiceId)) continue;
    if ((await rechnungsModus(context, p)) !== "ist") continue;
    // Wie gebucht (settled-amounts.ts, settlementTaxShares); ältere Zahlungen ohne gespeicherten Anteil aus dem Betrag
    const stored = p.taxSharesInvoiceId === p.invoiceId ? p.taxShares : null;
    const voll = totals.get(p.invoiceId)!;
    for (const share of recordedTaxShares(voll, p.amount, stored, mix.get(p.invoiceId) ?? [voll])) {
      revenue.push({
        type: "payment",
        date: p.date,
        invoiceId: p.invoiceId,
        number: p.number ?? "",
        customer: p.buyer?.name ?? "",
        treatment: p.treatment,
        exemptionReason: p.exemptionReason,
        rate: share.rate,
        base: share.base,
        tax: share.tax,
      });
    }
  }
  return revenue;
}
