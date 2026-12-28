import { formatDate } from "../../../../lib/format.ts";

/**
 * Frist der letzten Mahnung. Dass sie noch läuft, steht im Text statt in der Farbe des Knopfs: Knöpfe einer Zeile sind
 * `btn btn-sm`, `btn-primary` bleibt der einen Hauptaktion (DESIGN.md, Reihenfolge der Knöpfe; #2108)
 */
export function fristText(waiting: boolean, dueDate: string): string {
  return `Frist ${waiting ? "läuft bis" : "bis"} ${formatDate(dueDate)}`;
}

/** Mahnstufe aus einem anderen Programm, etwa „Stufe 2 in sevDesk“ */
export function fremdeStufe(source: string, level: number | string): string {
  return `Stufe ${level} in ${source === "sevdesk" ? "sevDesk" : source}`;
}

/** Tage überfällig, „1 Tag“ in der Einzahl (#2185) */
export function tageText(days: number): string {
  return `${days} ${days === 1 ? "Tag" : "Tage"}`;
}

/** Fehlende Raten in Worten (#4065): „Rate 2 von 6“ oder „Raten 2 bis 4 von 6“; Haben füllt sie der Reihe nach, dazwischen fehlt keine */
export function ratenWort(raten: readonly { nr: number; von: number }[]): string {
  const [erste, letzte] = [raten[0]!, raten.at(-1)!];
  if (raten.length === 1) return `Rate ${erste.nr} von ${erste.von}`;
  return `Raten ${erste.nr} ${raten.length === 2 ? "und" : "bis"} ${letzte.nr} von ${letzte.von}`;
}
