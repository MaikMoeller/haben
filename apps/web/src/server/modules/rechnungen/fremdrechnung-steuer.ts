import { formatEuro, TAX_RATES } from "@haben/core";
import { InvoiceError } from "./invoice-error.ts";
import { rebuildInvoiceLines } from "./positionen-nachbilden.ts";

/*
 * Steuer je Satz einer übernommenen Rechnung (#660): E-Rechnung und Formular nennen Netto und Steuer je Satz, gebucht wird
 * je Satz. Eigene Datei, weil fremdrechnung.ts an der Zeilengrenze steht.
 */

/** Haben kennt für Ausgangsrechnungen nur 0 %, 7 % und 19 % */
export const RATES = new Set<number>(TAX_RATES);

/** Zeilen mit demselben Satz zählen als einer: Eine E-Rechnung kann zwei 0-%-Kategorien (etwa E und Z) nennen, gebucht wird je Satz */
export function groupByRate(taxes: { rate: number; net: number; tax: number }[]): { rate: number; net: number; tax: number }[] {
  const sums = new Map<number, { rate: number; net: number; tax: number }>();
  for (const t of taxes) {
    const sum = sums.get(t.rate) ?? { rate: t.rate, net: 0, tax: 0 };
    sums.set(t.rate, { rate: t.rate, net: sum.net + t.net, tax: sum.tax + t.tax });
  }
  return [...sums.values()];
}

/** Je Steuersatz, nicht nur in der Summe: +1 Cent bei 19 % und −1 Cent bei 7 % verschöbe sonst die Kennzahlen der Voranmeldung */
export function rebuild(taxes: { rate: number; net: number; tax: number }[], number: string) {
  const result = rebuildInvoiceLines(
    taxes,
    (rate, mehrere) => `Rechnung ${number}${mehrere ? ` (${rate / 100} %)` : ""}`,
    (totals) => taxes.every((t) => totals.taxes.some((x) => x.rate === t.rate && x.base === t.net && x.tax === t.tax)) && totals.taxes.length === taxes.length,
  );
  if (result.ok) return result;
  throw new InvoiceError(
    `Die Steuer lässt sich nicht centgenau nachbilden (Rechnung ${formatEuro(taxes.reduce((n, t) => n + t.tax, 0))}, Haben ${formatEuro(result.netTax)}). Netto und Steuer je Satz bitte wie auf der Rechnung eintragen.`,
  );
}
