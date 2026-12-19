import type { ParsedTransaction } from "@haben/import";

/** Hinweis beim Dateiimport, wenn Umsätze nach heute datiert sind (vorgemerkte Posten, #2481) */
export function futureDateHint(transactions: readonly Pick<ParsedTransaction, "bookingDate">[], today: string): string | null {
  const count = transactions.filter((t) => t.bookingDate > today).length;
  return count === 0 ? null : count === 1 ? "1 Umsatz mit einem Datum nach heute (vorgemerkt)." : `${count} Umsätze mit einem Datum nach heute (vorgemerkt).`;
}
