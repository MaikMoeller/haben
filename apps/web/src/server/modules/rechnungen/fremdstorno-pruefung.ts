import { formatEuro } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";

/* Prüfung der E-Rechnung eines Stornos aus dem Fremdsystem (#1900), ohne Datenbank */

/** Ob die E-Rechnung etwas aufhebt: Gutschrift (Code 381 u. a., Beträge schon negiert) oder Rechnung mit negativem Betrag */
export const isCancellation = (invoice: IncomingInvoice) => invoice.isCreditNote || invoice.gross < 0;

type Rate = { rate: number; base: number; tax: number };

const byRate = (taxes: readonly Rate[]) => {
  const sums = new Map<number, Rate>();
  for (const t of taxes) {
    const sum = sums.get(t.rate) ?? { rate: t.rate, base: 0, tax: 0 };
    sums.set(t.rate, { rate: t.rate, base: sum.base + t.base, tax: sum.tax + t.tax });
  }
  return [...sums.values()].sort((a, b) => b.rate - a.rate);
};

/**
 * Heben Netto und Steuer je Satz der E-Rechnung die Rechnung genau auf? Dann ist sie ein Storno, sonst eine Korrektur
 * (#3108). Verglichen wird mit der Rechnung allein, nicht mit ihren Korrekturen.
 */
export function hebtGanzAuf(xmlTaxes: readonly Rate[], original: readonly Rate[]): boolean {
  const expected = byRate(original.map((t) => ({ rate: t.rate, base: -t.base, tax: -t.tax })));
  const given = byRate(xmlTaxes);
  return given.length === expected.length && given.every((t, i) => t.rate === expected[i]!.rate && t.base === expected[i]!.base && t.tax === expected[i]!.tax);
}

/** Was an der E-Rechnung des Stornos nicht zur Rechnung und zu den Angaben passt, oder null */
export function cancellationMismatch(
  xml: IncomingInvoice,
  original: { number: string; issueDate: string; taxes: Rate[] },
  input: { number: string; issueDate: string },
): string | null {
  if (!isCancellation(xml)) return "die E-Rechnung ist keine Gutschrift und hat keinen negativen Betrag";
  if (xml.currency !== "EUR") return `sie lautet auf ${xml.currency}`;
  if (xml.number !== input.number) return `Nummer ${xml.number} statt ${input.number}`;
  if (xml.issueDate !== input.issueDate) return `Datum ${xml.issueDate} statt ${input.issueDate}`;
  const ref = (xml.precedingInvoices ?? []).find((r) => r.number === original.number);
  if (!ref) return `sie nennt die Rechnung ${original.number} nicht (BT-25)`;
  if (ref.issueDate && ref.issueDate !== original.issueDate)
    return `sie nennt die Rechnung ${original.number} vom ${ref.issueDate} statt vom ${original.issueDate} (BT-26)`;
  if (!hebtGanzAuf(xml.taxes, original.taxes)) {
    const gross = (taxes: Rate[]) => formatEuro(taxes.reduce((n, t) => n + t.base + t.tax, 0));
    return `Netto oder Steuer je Satz heben die Rechnung nicht genau auf (Storno ${gross(xml.taxes)}, Rechnung ${gross(original.taxes)}); eine Minderung übernimmst du als Korrektur`;
  }
  return null;
}
