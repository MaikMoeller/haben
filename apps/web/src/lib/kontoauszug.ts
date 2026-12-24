import { addDays, formatEuro } from "@haben/core";
import { formatDate } from "./format.ts";

/* Anzeige der Kontoauszüge (#2546) */

type Zeitraum = { periodFrom: string; periodTo: string };

export function auszugName(a: Zeitraum & { number: string }): string {
  const zeitraum = `${formatDate(a.periodFrom)} – ${formatDate(a.periodTo)}`;
  return a.number ? `Auszug ${a.number} (${zeitraum})` : `Auszug ${zeitraum}`;
}

/** Endsaldo des nicht stornierten Auszugs, der unmittelbar vor diesem Zeitraum endet; null ohne einen solchen */
export function vorgaengerEnde<T extends Zeitraum & { id: string; closingBalance: number | null; cancelledAt: string | null }>(
  auszuege: readonly T[],
  { id, periodFrom }: { id: string | null; periodFrom: string },
): T["closingBalance"] {
  const davor = auszuege
    .filter((a) => a.id !== id && !a.cancelledAt && a.periodFrom < periodFrom && a.periodTo <= periodFrom && a.periodTo >= addDays(periodFrom, -1))
    .sort((a, b) => b.periodTo.localeCompare(a.periodTo))[0];
  return davor?.closingBalance ?? null;
}

const mitVorzeichen = (cent: number) => `${cent > 0 ? "+" : "−"}${formatEuro(Math.abs(cent))}`;

/** Sätze zur Saldenprüfung; leer, wenn alles aufgeht oder Angaben fehlen */
export function saldenHinweise({ differenzEnde, differenzAnfang }: { differenzEnde: number | null; differenzAnfang: number | null }): string[] {
  return [
    differenzEnde !== null && `Anfangssaldo und Umsätze weichen um ${mitVorzeichen(differenzEnde)} vom Endsaldo ab.`,
    differenzAnfang !== null && `Der Anfangssaldo weicht um ${mitVorzeichen(differenzAnfang)} vom Endsaldo des Auszugs davor ab.`,
  ].filter((text): text is string => Boolean(text));
}
