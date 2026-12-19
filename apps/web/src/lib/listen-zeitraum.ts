import { bwaZeitraum, MONTHS, WIRTSCHAFTSJAHR_KALENDERJAHR, type Zeitraum, kalenderjahr } from "@haben/core";
import { z } from "zod";
import { formatDate } from "./format.ts";

/*
 * Zeitraum als Filter über Belegen und Bankumsätzen (#2330): in der Adresse nur `von` und `bis` als ISO-Datum, beide
 * eingeschlossen, jede Grenze für sich wählbar. Gewählt wird ein Jahr, ein Quartal, ein Monat oder frei von bis
 * (`ZeitraumPicker`); so zeigt ein geteilter Link später denselben Ausschnitt.
 */

export type ListenZeitraum = { von?: string | undefined; bis?: string | undefined };

/** ISO-Datum in der Adresse und an der Server-Funktion, nur Tage, die es gibt: den 30. Februar lehnte Postgres erst beim Vergleich ab */
export const isoDatum = z.iso.date();

/** `von` und `bis` im Schema einer Server-Funktion */
export const zeitraumFelder = { von: isoDatum.optional(), bis: isoDatum.optional() };

/** Jahr, Quartal (1–4) oder Monat (1–12) eines Jahres als Zeitraum */
// Kalenderjahr: Filter über Belegen und Bankumsätzen, Quartale und Monate wie die Voranmeldung, kein Buchungsjahr (#2880)
export const jahrZeitraum = (jahr: number) => bwaZeitraum("jahr", jahr, undefined, WIRTSCHAFTSJAHR_KALENDERJAHR);
export const quartalZeitraum = (jahr: number, quartal: number) => bwaZeitraum("quartal", jahr, quartal, WIRTSCHAFTSJAHR_KALENDERJAHR);
export const monatZeitraum = (jahr: number, monat: number) => bwaZeitraum("monat", jahr, monat, WIRTSCHAFTSJAHR_KALENDERJAHR);

/** Ob der Zeitraum genau dieser ist, etwa für die Markierung im Raster */
export const istZeitraum = (zeitraum: ListenZeitraum, kandidat: Zeitraum) => zeitraum.von === kandidat.von && zeitraum.bis === kandidat.bis;

/** Text im Auslöser: „2026“, „4. Quartal 2026“, „November 2026“, sonst die Daten; null ohne Zeitraum */
export function zeitraumText(zeitraum: ListenZeitraum): string | null {
  const { von, bis } = zeitraum;
  if (!von && !bis) return null;
  if (!von) return `bis ${formatDate(bis!)}`;
  if (!bis) return `ab ${formatDate(von)}`;
  // Kalenderjahr: Anzeige des Kalenderjahrs eines Datums
  const jahr = kalenderjahr(von);
  if (istZeitraum(zeitraum, jahrZeitraum(jahr))) return String(jahr);
  for (let q = 1; q <= 4; q++) if (istZeitraum(zeitraum, quartalZeitraum(jahr, q))) return `${q}. Quartal ${jahr}`;
  const monat = Number(von.slice(5, 7));
  if (istZeitraum(zeitraum, monatZeitraum(jahr, monat))) return `${MONTHS[monat - 1]} ${jahr}`;
  return `${formatDate(von)} bis ${formatDate(bis)}`;
}

/** Ob ein Tag (YYYY-MM-DD) im Zeitraum liegt; ohne Zeitraum liegt jeder darin */
export function imZeitraum(tag: string, { von, bis }: ListenZeitraum): boolean {
  return (!von || tag >= von) && (!bis || tag <= bis);
}

export const zeitraumGesetzt = ({ von, bis }: ListenZeitraum) => Boolean(von || bis);
