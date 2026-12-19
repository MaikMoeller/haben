import { PARTY_RULES } from "./party-rules.ts";
import { TEXT_RULES } from "./text-rules.ts";
import type { OwnCompany, OwnInvoiceInput, OwnInvoiceRule, OwnInvoiceVerdict } from "./types.ts";
import { verdictOf } from "./verdict.ts";

export type * from "./types.ts";
export { isOwnName, isOwnUstId, nameCore } from "./company-match.ts";
export { creditNoteHint, creditNotePossible, detectCreditNote, SELF_BILLED_INVOICE, type CreditNoteInput } from "./credit-note.ts";
export { OWN_INVOICE_LIKELY, OWN_INVOICE_SURE } from "./verdict.ts";

/*
 * Erkennt eine eigene Ausgangsrechnung unter den Belegen. Jede Regel liefert Signale mit Richtung und Konfidenz;
 * eine neue Heuristik ist eine weitere Funktion in `OWN_INVOICE_RULES` (oder im Aufruf übergeben), sonst ändert sich
 * nichts. Die Zusammenfassung der Signale steht in `verdict.ts` und gilt auch für die erhaltene Gutschrift
 * (credit-note.ts): Dort ist die Frage dieselbe, nämlich ob der Beleg unsere Ausgangsrechnung ist.
 */

export const OWN_INVOICE_RULES: OwnInvoiceRule[] = [...PARTY_RULES, ...TEXT_RULES];

export function detectOwnInvoice(input: OwnInvoiceInput, company: OwnCompany, rules: OwnInvoiceRule[] = OWN_INVOICE_RULES): OwnInvoiceVerdict {
  return verdictOf(rules.flatMap((rule) => rule(input, company)));
}

/** Hinweis am Beleg mit den Gründen, die dafür sprechen; null, wenn nichts erkannt wurde */
export function ownInvoiceHint(verdict: OwnInvoiceVerdict): string | null {
  if (verdict.level === "keine") return null;
  const reasons = verdict.signals.filter((s) => s.direction === "own").map((s) => s.reason);
  const head =
    verdict.level === "sicher" ? "Das ist eine eigene Ausgangsrechnung, keine Ausgabe." : "Das ist vermutlich eine eigene Ausgangsrechnung, keine Ausgabe.";
  return `${head} ${reasons.join(" ")} Haben schlägt deshalb keine Ausgabe vor; ist es doch ein Eingangsbeleg, trag Kategorie und Beträge von Hand ein.`;
}
