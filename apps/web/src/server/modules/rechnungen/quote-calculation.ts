import {
  arbeitskostenFelder,
  chosenWithLayout,
  computeInvoice,
  countsInTotal,
  discountFromColumns,
  discountedLineAmount,
  netOf,
  type Discount,
  type InvoiceCalculation,
  type LineLayout,
  type QuoteLineKind,
} from "@haben/core";
import type { Quote, QuoteLine } from "./quote-draft-schema.ts";

/* Summen eines Angebots und der Auftrag nach der Auswahl des Kunden */

type CalcLine = Parameters<typeof computeInvoice>[0][number] & { kind?: QuoteLineKind | null; recurring?: boolean | null };

/**
 * Summen eines Angebots aus den Positionen, die zählen, mit Positions- und Gesamtrabatt; optionale und alternative
 * Positionen haben ihr Netto für sich (ohne Gesamtrabatt), denn sie stehen nur zur Wahl.
 */
export function quoteCalculation(lines: CalcLine[], priceMode: "netto" | "brutto", discount: Discount | null): InvoiceCalculation {
  const counts = (l: CalcLine) => countsInTotal({ kind: l.kind ?? null, recurring: l.recurring });
  const counted = lines.filter(counts);
  const calc = computeInvoice(counted, priceMode, discount);
  let next = 0;
  const lineNets = lines.map((line) => (counts(line) ? calc.lineNets[next++]! : netOf(discountedLineAmount(line), line.taxRate, priceMode)));
  return { ...calc, lineNets, lineAmounts: lines.map((l) => discountedLineAmount(l)) };
}

/** Positionen in der Form, die computeInvoice und quoteCalculation lesen */
export const calcLines = (lines: QuoteLine[]) =>
  lines.map((line) => ({
    ...line,
    taxRate: line.taxRate as 1900 | 700 | 0,
    discount: discountFromColumns(line.discountPercent, line.discountAmount),
    ...arbeitskostenFelder(line),
  }));

/** Summen der laufenden Positionen (#4218) je Intervall, ohne den Gesamtrabatt: er gilt nur für das Einmalige */
export const recurringCalculation = (lines: CalcLine[], priceMode: "netto" | "brutto"): InvoiceCalculation =>
  computeInvoice(
    lines.filter((l) => l.recurring),
    priceMode,
    null,
  );

/** Block der laufenden Positionen auf dem Angebot (#4218); leer ohne laufende Position oder Intervall */
export function recurringOnDocument(
  lines: CalcLine[],
  priceMode: "netto" | "brutto",
  terms: { recurrence: string | null; minTermMonths: number | null; noticePeriod: string | null },
) {
  if (!terms.recurrence || !lines.some((l) => l.recurring)) return {};
  return {
    recurring: {
      interval: terms.recurrence,
      totals: recurringCalculation(lines, priceMode).totals,
      ...(terms.minTermMonths ? { minTermMonths: terms.minTermMonths } : {}),
      ...(terms.noticePeriod ? { noticePeriod: terms.noticePeriod } : {}),
    },
  };
}

/**
 * Auftrag nach der Auswahl des Kunden: gewählte optionale und alternative Positionen statt der Hauptpositionen, als normale
 * Positionen; ohne Auswahl die Hauptpositionen. Grundlage für Rechnung, Abschläge, Zahlungsplan und Auftragsbestätigung.
 * `kept` schränkt weiter ein, etwa auf eine Teilmenge. `following`: Zeilen, die danach kommen,
 * siehe keepLayout.
 */
export function orderLines(
  { groupedNumbering }: Pick<Quote, "groupedNumbering">,
  lines: QuoteLine[],
  choices: number[],
  kept: (line: QuoteLine) => boolean = () => true,
  following: readonly LineLayout[] = [],
): QuoteLine[] {
  // Mit der Gliederung einer nicht gewählten Position (#2084)
  // Laufende Positionen gehen in die wiederkehrende Rechnung (#4218), nicht in Rechnung, Zahlungsplan oder Bestätigung
  return chosenWithLayout(lines, choices, groupedNumbering, (line) => !line.recurring && kept(line), following).map((line) => ({ ...line, kind: null }));
}

/** Summen des Auftrags nach der Auswahl, mit den Rabatten des Angebots */
export function orderCalculation(quote: Quote, lines: QuoteLine[], choices: number[]): InvoiceCalculation {
  return computeInvoice(calcLines(orderLines(quote, lines, choices)), quote.priceMode, discountFromColumns(quote.discountPercent, quote.discountAmount));
}
