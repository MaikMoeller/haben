import { addDays } from "./holidays.ts";
import { type Recurrence, recurrenceParts } from "./recurrence.ts";
import { addMonthsAnchored } from "./recurring.ts";

/*
 * Intervall und Folgetermin aus dem Leistungszeitraum einer Rechnung (#4479): Eine Rechnung über ein Jahr kommt meist im
 * nächsten Jahr wieder. Nur ein Vorschlag fürs Formular, angelegt wird nichts.
 */

const INTERVALLE = ["P1M", "P3M", "P6M", "P1Y"] as const satisfies readonly Recurrence[];

export interface Folgezeitraum {
  recurrence: (typeof INTERVALLE)[number];
  /** Der erste Tag nach dem Zeitraum */
  nextDate: string;
}

/**
 * Null, wenn der Zeitraum keinen Monat, kein Quartal, kein halbes und kein ganzes Jahr umfasst. Versicherer drucken als Ende oft
 * den Tag, an dem der nächste Zeitraum beginnt („01.11.2026 bis 01.11.2027“); auch das ist ein Jahr.
 */
export function folgezeitraum(from: string | null | undefined, to: string | null | undefined): Folgezeitraum | null {
  if (!from || !to) return null;
  const tag = Number(from.slice(8, 10));
  const treffer = INTERVALLE.map((recurrence) => ({ recurrence, nextDate: addMonthsAnchored(from, recurrenceParts(recurrence).months!, tag) }));
  return treffer.find(({ nextDate }) => to === nextDate || to === addDays(nextDate, -1)) ?? null;
}
