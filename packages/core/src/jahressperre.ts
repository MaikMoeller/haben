import { currentMonth } from "./period.ts";

/**
 * Jahressperre für Rechenwerte, die jedes Jahr neu erscheinen (PAP der Lohnsteuer, Abgaben für
 * gewerbliche Minijobs). Haben rechnet ein Jahr ohne hinterlegte Werte nicht, auch nicht mit denen des Vorjahres.
 */

/**
 * Jahre, deren Werte am Tag `heute` fehlen: das laufende Jahr nach deutscher Zeit. Ohne seine Werte rechnet Haben die
 * Lohnabrechnung nicht; dann soll die CI fehlschlagen, also frühestens am 1. Januar.
 */
export function fehlendeJahre(heute: Date, hinterlegt: readonly number[]): number[] {
  const { year } = currentMonth(heute);
  return hinterlegt.includes(year) ? [] : [year];
}

/**
 * Das folgende Jahr, wenn im Dezember seine Werte fehlen. Der Workflow „Jahreswerte prüfen“ meldet es als Issue, statt
 * Pull Requests zu blockieren: Am 1. Dezember sind die Werte amtlich meist noch nicht vollständig (vom PAP 2027 gab es am
 * 1.12.2026 nur den Entwurf vom 8.10.2026).
 */
export function upcomingMissingYears(today: Date, stored: readonly number[]): number[] {
  const { year, month } = currentMonth(today);
  return month === 12 && !stored.includes(year + 1) ? [year + 1] : [];
}
