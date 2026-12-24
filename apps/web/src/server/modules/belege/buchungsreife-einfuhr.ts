import { einfuhrumsatzsteuerIssues, einfuhrumsatzsteuerPositionenIssues, type SelfAssessedTax } from "@haben/core";
import type { BookingIssue } from "./buchungsreife.ts";
import { einzigePosition, privatteil, type Belegposition } from "./positionen.ts";

/**
 * Was beim Buchen gegen Einfuhrumsatzsteuer (Kz 62) spricht: der Bescheid des Zolls allein als ein Betrag zu 0 %; mit anderen
 * Positionen (Zoll, Gebühr des Frachtführers) gilt dieselbe Regel je Position (#3648).
 */
export function einfuhrumsatzsteuerProbleme(
  doc: { privateShare: number; reverseCharge: SelfAssessedTax | null; erstattetBezahltes: boolean },
  amounts: readonly { taxRate: number; net: number; tax: number }[],
  positionen: readonly Belegposition[],
  vollerAbzug: boolean,
): BookingIssue[] {
  const anPositionen = (texts: string[]) => texts.map((text): BookingIssue => ({ text, feld: "positions" }));
  if (!positionen.some((p) => p.category === "einfuhrumsatzsteuer")) return [];
  if (einzigePosition(positionen)?.category === "einfuhrumsatzsteuer") {
    const privat = privatteil({ privateShare: doc.privateShare }, positionen);
    const rows = amounts.map((a) => ({ rate: a.taxRate, base: a.net, tax: a.tax }));
    return anPositionen(einfuhrumsatzsteuerIssues({ taxes: rows }, vollerAbzug, privat, doc.reverseCharge));
  }
  // Entnahmen der anderen Positionen sind erlaubt; eine von der Einfuhrumsatzsteuer abgespaltene prüft die Funktion am Verweis
  const issues = anPositionen(
    einfuhrumsatzsteuerPositionenIssues(positionen, vollerAbzug, privatteil({ privateShare: doc.privateShare }, []), doc.reverseCharge),
  );
  if (doc.erstattetBezahltes) issues.push({ text: "„Erstattet bereits Bezahltes“ gibt es nicht bei der Einfuhrumsatzsteuer", feld: "erstattetBezahltes" });
  return issues;
}
