import type { CentRange } from "@haben/core";
import { type SQL, type SQLWrapper, between, or, sql } from "drizzle-orm";

/** Maskiert SQL-LIKE-Platzhalter, damit Nutzereingaben mit % oder _ buchstäblich gesucht werden */
export function likePattern(query: string, prefix = false): string {
  const escaped = query.trim().replace(/[\\%_]/g, "\\$&");
  return `${prefix ? "" : "%"}${escaped}%`;
}

/**
 * Wer den alten Namen „Lexoffice“ sucht, findet auch Texte mit dem heutigen, etwa die Notiz „Aus Lexware Office
 * übernommen“ (#4657). `heute` ist der heutige Name in der Schreibweise der verglichenen Spalte.
 */
export function auchHeutigerName(muster: string, heute: string, trifft: (muster: string) => SQL): SQL {
  const neu = muster.replace(/lexoffice/gi, heute);
  return neu === muster ? trifft(muster) : sql`(${trifft(muster)} or ${trifft(neu)})`;
}

export function unaccentIlike(column: SQLWrapper, pattern: string) {
  return auchHeutigerName(pattern, "Lexware Office", (muster) => sql`haben_unaccent(${column}) ilike haben_unaccent(${muster})`);
}

export function numberRank(column: SQLWrapper, query: string) {
  return sql`case when lower(${column}) = lower(${query}) then 0 when ${column} ilike ${likePattern(query, true)} then 1 else 2 end`;
}

/**
 * Betrag im Bereich aus `parseEuroSearchRange` (ganzer Euro oder genau); `between` nutzt einen btree-Index auf der Spalte.
 * Nur auf Brutto- bzw. gezahlte Beträge anwenden, nicht auf netto oder offene Reste (entschieden in #1038, search-money.ts).
 */
export function amountIn(column: SQLWrapper, range: CentRange) {
  return between(column, range.min, range.max);
}

/** Wie `amountIn`, dazu der Gegenwert mit umgekehrtem Vorzeichen (Bankumsatz, Kasse, Belege im Archiv) */
export function amountInEitherSign(column: SQLWrapper, range: CentRange) {
  return or(between(column, range.min, range.max), between(column, -range.max, -range.min));
}

/**
 * `spalte in (abfrage1 union abfrage2 …)`: Jede Teilabfrage behält ihren Index. Ein OR mit Unterabfragen (etwa nach
 * Kontakt oder Positionen) ließe PostgreSQL dagegen jede Zeile der Tabelle lesen und prüfen (#2075).
 */
export function inEinerVon(spalte: SQLWrapper, abfragen: readonly SQLWrapper[]) {
  return sql`${spalte} in (${sql.join(
    abfragen.map((abfrage) => sql`(${abfrage})`),
    sql` union `,
  )})`;
}
