import type { InvoiceTotals, TaxBreakdown } from "./invoice.ts";
import { formatEuro } from "./money.ts";

/*
 * Rundungsbetrag der E-Rechnung (BT-114, #4610): Der zu zahlende Betrag ist BT-112 + BT-114 (EN 16931, BR-CO-16). Haben
 * legt den Rundungsbetrag auf die Bemessungsgrundlage eines Steuersatzes und lässt die Steuer, wie sie auf dem Beleg steht;
 * so laufen Buchung, offener Posten, Storno und Voranmeldung ohne eigene Spalte. Dass Steuer und Grundlage × Satz dann um
 * einen Cent abweichen können, lässt EN 16931 zu (BR-CO-17, BR-S-09: Abweichung unter einer Währungseinheit).
 * Addiert wird nach dem Nachrechnen der Positionen: Netto + Cent bei gleicher Steuer ergibt computeInvoice nicht immer.
 * Der Cent gehört zum Entgelt und damit in den Erlös (§ 10 Abs. 1 Satz 2 UStG,
 * https://www.gesetze-im-internet.de/ustg_1980/__10.html).
 */

/** Ab einer Währungseinheit ist es keine Rundung mehr */
const GRENZE = 100;

export function rundungsProblem(rounding: number): string | null {
  return Math.abs(rounding) < GRENZE ? null : `der Rundungsbetrag (BT-114) ist ${formatEuro(rounding)}; Haben übernimmt nur Rundungen unter 1,00 €`;
}

/** Der Satz, der den Cent trägt: größter Bruttobetrag, bei Gleichstand der höhere Satz; dem Betrag nach, damit das Storno denselben wählt */
function traeger(taxes: readonly TaxBreakdown[]): number | undefined {
  const betrag = (t: TaxBreakdown) => Math.abs(t.base + t.tax);
  return [...taxes].sort((a, b) => betrag(b) - betrag(a) || b.rate - a.rate)[0]?.rate;
}

/** Netto und Steuer je Satz mit dem Rundungsbetrag; steht ein Satz mehrfach da, geht er in den ersten Eintrag */
export function taxesMitRundung<T extends TaxBreakdown>(taxes: readonly T[], rounding: number): T[] {
  const index = rounding === 0 ? -1 : taxes.findIndex((t) => t.rate === traeger(taxes));
  return taxes.map((t, i) => (i === index ? { ...t, base: t.base + rounding } : t));
}

/** Summen und Positionen mit dem Rundungsbetrag; er geht in die erste Position des tragenden Satzes */
export function mitRundung<L extends { taxRate: number; unitPrice: number; net: number }, R extends { totals: InvoiceTotals; lines: L[] }>(
  rechnung: R,
  rounding: number,
): R {
  const rate = rounding === 0 ? undefined : traeger(rechnung.totals.taxes);
  const index = rechnung.lines.findIndex((l) => l.taxRate === rate);
  if (index < 0) return rechnung;
  const { totals } = rechnung;
  return {
    ...rechnung,
    totals: { ...totals, net: totals.net + rounding, gross: totals.gross + rounding, taxes: taxesMitRundung(totals.taxes, rounding) },
    lines: rechnung.lines.map((l, i) => (i === index ? { ...l, unitPrice: l.unitPrice + rounding, net: l.net + rounding } : l)),
  };
}

/**
 * Was Haben je Satz auf die Beträge der E-Rechnung einer Rechnung gelegt hat: die Differenz aus Beleg in Haben und Datei.
 * Bei Rechnungen ohne Rundungsbetrag oder von vor #4610 leer.
 */
export function centImBeleg(gedruckt: readonly TaxBreakdown[], inHaben: readonly TaxBreakdown[]): Map<number, number> {
  const cent = new Map<number, number>();
  for (const t of inHaben) {
    const netto = gedruckt.filter((g) => g.rate === t.rate).reduce((n, g) => n + g.base, 0);
    const differenz = t.base - netto;
    if (differenz !== 0 && Math.abs(differenz) < GRENZE) cent.set(t.rate, differenz);
  }
  return cent;
}
