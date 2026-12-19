import { kalenderjahrZeitraum, wirtschaftsjahrZu } from "@haben/core";
import { sql } from "drizzle-orm";

/*
 * Das Archiv ist nach Kalenderjahren geordnet (#2880): Nummernkreise, Voranmeldungen und Kontoauszüge laufen im
 * Kalenderjahr, und die Aufbewahrungsfrist beginnt mit dem Schluss des Kalenderjahres (§ 147 Abs. 4 AO). Ein
 * DATEV-Stapel gehört zu dem Wirtschaftsjahr, für das er erstellt ist (stapelJahr).
 */

/**
 * Jahr eines DATEV-Stapels: das Wirtschaftsjahr der Firma, in dem der Beginn aus seinem Kopf (Feld 13) liegt, benannt nach
 * dem Kalenderjahr seines Endes. Der Beginnmonat kommt aus den Firmendaten, nicht aus dem Stapel: Ein Stapel eines
 * Rumpfwirtschaftsjahres beginnt mitten im Jahr.
 */
export const stapelJahr = (wjBeginn: string, beginnMonat: number) => wirtschaftsjahrZu(wjBeginn, { beginnMonat }).jahr;

/** Grenzen eines Archivjahrs: erster und letzter Tag für Datumsspalten */
export const yearStart = (year: number) => kalenderjahrZeitraum(year).von;
export const yearEnd = (year: number) => kalenderjahrZeitraum(year).bis;
/** Beginn eines Jahres in deutscher Zeit, für Zeitstempel-Spalten */
export const berlinStart = (year: number) => sql`(${`${yearStart(year)} 00:00:00`}::timestamp at time zone 'Europe/Berlin')`;
