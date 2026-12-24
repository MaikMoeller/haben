import { addDays } from "./holidays.ts";
import type { Cents } from "./money.ts";

/*
 * Kontoauszug als Datei, dem seine Umsätze zugeordnet werden (#2546). Die Salden trägt die Person selbst vom Auszug ab;
 * die Prüfung ist ein Hinweis und sperrt nichts: Ein Auszug kann Umsätze enthalten, die Haben nicht kennt.
 */

/** So viele Tage vor und nach dem Zeitraum lassen sich Umsätze noch dazunehmen (Buchungstag weicht vom Auszugstag ab) */
export const AUSZUG_SPIELRAUM_TAGE = 10;

export type AuszugZeitraum = { von: string; bis: string };

export function imAuszugZeitraum(tag: string, { von, bis }: AuszugZeitraum): boolean {
  return tag >= von && tag <= bis;
}

export function auszugKandidatenZeitraum({ von, bis }: AuszugZeitraum): AuszugZeitraum {
  return { von: addDays(von, -AUSZUG_SPIELRAUM_TAGE), bis: addDays(bis, AUSZUG_SPIELRAUM_TAGE) };
}

/**
 * `differenzEnde`: Anfangssaldo plus Umsätze minus Endsaldo; `differenzAnfang`: Anfangssaldo minus Endsaldo des Auszugs
 * davor. null, wenn es aufgeht oder eine Angabe fehlt.
 */
export function auszugSaldenPruefung(salden: { anfang: Cents | null; ende: Cents | null; betraege: readonly Cents[]; vorgaengerEnde: Cents | null }): {
  differenzEnde: Cents | null;
  differenzAnfang: Cents | null;
} {
  const { anfang, ende, betraege, vorgaengerEnde } = salden;
  const abweichung = (a: number | null, b: number | null): Cents | null => (a === null || b === null || a === b ? null : a - b);
  const gerechnet = anfang === null ? null : betraege.reduce<number>((summe, betrag) => summe + betrag, anfang);
  return { differenzEnde: abweichung(gerechnet, ende), differenzAnfang: abweichung(anfang, vorgaengerEnde) };
}
