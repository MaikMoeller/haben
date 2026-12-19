import type { OwnInvoiceLevel, OwnInvoiceSignal, OwnInvoiceVerdict } from "./types.ts";

/*
 * Zusammenfassung der Signale zu einem Ergebnis, gemeinsam für die Erkennung eigener Ausgangsrechnungen (detectOwnInvoice)
 * und erhaltener Gutschriften (detectCreditNote). Je Regel und Richtung zählt nur das stärkste Signal, damit eine Kennung,
 * die dreimal auf dem Beleg steht, nicht dreimal zählt. Die Regeln einer Richtung werden als unabhängige Hinweise
 * verknüpft (1 − ∏(1 − Konfidenz)); Hinweise der Gegenrichtung mindern das Ergebnis im selben Maß.
 */

/** Ab dieser Konfidenz gilt der Beleg sicher als eigene Rechnung bzw. Gutschrift */
export const OWN_INVOICE_SURE = 0.9;
/** Ab dieser Konfidenz gibt es den Hinweis „vermutlich“ */
export const OWN_INVOICE_LIKELY = 0.6;

export function verdictOf(signals: OwnInvoiceSignal[]): OwnInvoiceVerdict {
  const strongest = strongestPerRule(signals);
  const own = combined(strongest.filter((s) => s.direction === "own"));
  const foreign = combined(strongest.filter((s) => s.direction === "foreign"));
  const confidence = own * (1 - foreign);
  return { level: levelOf(confidence), confidence, signals: strongest };
}

function strongestPerRule(signals: OwnInvoiceSignal[]): OwnInvoiceSignal[] {
  const strongest = new Map<string, OwnInvoiceSignal>();
  for (const signal of signals) {
    const key = `${signal.rule}:${signal.direction}`;
    const seen = strongest.get(key);
    if (!seen || signal.confidence > seen.confidence) strongest.set(key, signal);
  }
  return [...strongest.values()].sort((a, b) => b.confidence - a.confidence);
}

function combined(signals: OwnInvoiceSignal[]): number {
  return 1 - signals.reduce((rest, signal) => rest * (1 - clamp(signal.confidence)), 1);
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function levelOf(confidence: number): OwnInvoiceLevel {
  if (confidence >= OWN_INVOICE_SURE) return "sicher";
  if (confidence >= OWN_INVOICE_LIKELY) return "vermutlich";
  return "keine";
}
