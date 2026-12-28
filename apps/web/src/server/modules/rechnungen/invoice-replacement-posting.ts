import {
  elternkonto,
  istAnlagenabgangKonto,
  istRechnungsErloesKonto,
  type Erloeswaehrung,
  type InvoiceRevenuePosition,
  type InvoiceTotals,
  type Kontenrahmen,
  type PostingLine,
} from "@haben/core";
import { and, eq } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { datevKostenstellenProblem, type openBooks, post, type Posting, reverseLinesIn } from "../buchhaltung/index.ts";
import { loadOwnAccountParents } from "../eigene-konten/index.ts";
import { invoiceBookings } from "./invoice-booking-plan.ts";
import { InvoiceError } from "./invoice-error.ts";
import { normalReplacementId } from "./invoice-replacement.ts";
import type { Invoice } from "./invoices.ts";

/** Die Rechnung dokumentiert dieselbe Leistung. Nur die bereits gebuchten Zeilen ihres Papierstornos ausgleichen. */
async function restorePaperCancellation(tx: Tx, books: Awaited<ReturnType<typeof openBooks>>, replacementId: string, replacedId: string, description: string) {
  const { invoices, journalEntries, journalLines } = schema;
  const entries = await tx
    .select({ entry: journalEntries })
    .from(invoices)
    .innerJoin(journalEntries, and(eq(journalEntries.sourceType, "invoice"), eq(journalEntries.sourceId, invoices.id)))
    .where(and(eq(invoices.correctsId, replacedId), eq(invoices.kind, "storno"), eq(invoices.status, "final")));
  for (const { entry } of entries) {
    const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entry.id));
    const kontenrahmen = entry.kontenrahmen as Kontenrahmen;
    await post(tx, books, {
      date: entry.date,
      description: `Rechnungsaustausch · ${description}`,
      sourceType: "invoice",
      sourceId: replacementId,
      reversesId: entry.id,
      lines: reverseLinesIn(
        kontenrahmen,
        books.kontenrahmen,
        lines.map((line) => ({
          account: line.account,
          debit: line.debit,
          credit: line.credit,
          taxCode: line.taxCode as PostingLine["taxCode"],
          basis: line.basis,
          kost1: line.kost1,
          kost2: line.kost2,
          euerGruppierung: line.euerGruppierung,
        })),
        await loadOwnAccountParents(kontenrahmen, tx),
      ),
    });
  }
}

/** Bucht die festgeschriebene Rechnung: Abschläge mit Verfahren „deferred“ eigens, sonst Erlös und Umsatzsteuer */
export async function postInvoice(
  tx: Tx,
  invoice: Invoice,
  totals: InvoiceTotals,
  company: Awaited<ReturnType<typeof openBooks>>,
  corrects: Invoice | undefined,
  description: string,
  positionen?: readonly InvoiceRevenuePosition[],
  waehrung?: Erloeswaehrung,
): Promise<void> {
  const replacedId = normalReplacementId(invoice);
  if (replacedId) return restorePaperCancellation(tx, company, invoice.id, replacedId, description);
  for (const posting of await rechnungsBuchungen(tx, invoice, totals, company, corrects, description, positionen, waehrung)) await post(tx, company, posting);
}

/** Die Buchungen der Rechnung, ohne zu buchen; das Festschreiben bucht sie, die Buchungsvorschau zeigt sie (#3743) */
export async function rechnungsBuchungen(
  tx: Tx,
  invoice: Invoice,
  totals: InvoiceTotals,
  company: Awaited<ReturnType<typeof openBooks>>,
  corrects: Invoice | undefined,
  description: string,
  positionen?: readonly InvoiceRevenuePosition[],
  waehrung?: Erloeswaehrung,
): Promise<Posting[]> {
  const assetDisposal = await alsAnlagenverkauf(tx, invoice, corrects);
  const bookings = await invoiceBookings(tx, invoice, totals, company.kontenrahmen, assetDisposal, corrects, positionen, waehrung);
  return bookings.flatMap((booking) => {
    const lines = invoice.igAdvanceOnDelivery ? booking.lines.map((line) => ({ ...line, taxCode: null })) : booking.lines;
    const problem = datevKostenstellenProblem(company, { ...booking, lines, description });
    if (problem) throw new InvoiceError(problem);
    // Die Forderung der EÜR bleibt gebucht. Kz 41 erhält ihre Basis aus dem Plan zur Schlusslieferung.
    return booking.lines.length ? [{ date: booking.date, description, sourceType: "invoice" as const, sourceId: invoice.id, lines }] : [];
  });
}

/**
 * Bucht die Rechnung auf die Verkaufskonten einer Anlage (#2022)? Eine neue nach ihrem Kennzeichen „Verkauf aus dem
 * Anlagevermögen“. Storno und Korrektur folgen den Konten der Rechnung, die sie korrigieren: Vor #2022 buchte eine Rechnung
 * mit dem Kennzeichen auf das normale Erlöskonto, ihr Storno muss es dort ausgleichen. Ohne Erlös in der Buchung (etwa ein
 * Abschlag, dessen Plan die Buchung ersetzt) zählt das Kennzeichen.
 */
async function alsAnlagenverkauf(tx: Tx, invoice: Invoice, corrects: Invoice | undefined): Promise<boolean> {
  const kennzeichen = invoice.taxDetails?.assetDisposal ?? false;
  if (!corrects) return kennzeichen;
  const { journalEntries, journalLines, ownAccounts } = schema;
  const lines = await tx
    .select({ account: journalLines.account, kontenrahmen: journalEntries.kontenrahmen, parent: ownAccounts.parentCategory })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(ownAccounts, and(eq(ownAccounts.kontenrahmen, journalEntries.kontenrahmen), eq(ownAccounts.account, journalLines.account)))
    .where(and(eq(journalEntries.sourceType, "invoice"), eq(journalEntries.sourceId, corrects.id)));
  if (lines.some((l) => istAnlagenabgangKonto(l.kontenrahmen as Kontenrahmen, l.account))) return true;
  if (lines.some((l) => istRechnungsErloesKonto(l.kontenrahmen as Kontenrahmen, elternkonto(l.kontenrahmen as Kontenrahmen, l.account, l.parent))))
    return false;
  return kennzeichen;
}
