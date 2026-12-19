import { MONTHS, monthOfDate, wirtschaftsjahrZu, type ManualKind } from "@haben/core";
import { formatDate } from "../../../lib/format.ts";

const vollstaendig = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date));

/**
 * Fehler am Tag einer manuellen Buchung (neu.tsx): fehlt, liegt in der Zukunft oder ist bei einer Eröffnungsbuchung nicht der
 * erste Tag des Wirtschaftsjahres (Beginnmonat aus den Firmendaten, beim Kalenderjahr der 1. Januar).
 */
export function buchungsdatumFehler(date: string, today: string, kind: ManualKind, beginnMonat: number): string | null {
  if (!vollstaendig(date)) return "Wähle das Datum.";
  if (date > today) return `Wähle einen Tag bis ${formatDate(today)}.`;
  const monat = MONTHS[beginnMonat - 1];
  return kind === "eroeffnung" && wirtschaftsjahrZu(date, { beginnMonat }).von !== date
    ? `Eine Eröffnungsbuchung steht am 1. ${monat}; wähle den 1. ${monat} des Jahres.`
    : null;
}

/** Jahr des Wirtschaftsjahres, in dem der Tag liegt, für die Art der Gewinnermittlung; 0 ohne vollständiges Datum */
export function buchungsjahr(date: string, beginnMonat: number): number {
  return vollstaendig(date) ? wirtschaftsjahrZu(date, { beginnMonat }).jahr : 0;
}

/** Tag, den die Wahl der Eröffnungsbuchung einsetzt: der erste Tag des Wirtschaftsjahres; ein unvollständiges Feld bleibt */
export function eroeffnungstag(date: string, beginnMonat: number): string {
  return vollstaendig(date) ? wirtschaftsjahrZu(date, { beginnMonat }).von : date;
}

/** Suche der Seite Buchungen für den Monat eines Tages; sie zeigt Kalendermonate, unabhängig vom Wirtschaftsjahr */
export function journalMonat(date: string): { jahr: number; monat: number } {
  const { year, month } = monthOfDate(date);
  return { jahr: year, monat: month };
}
