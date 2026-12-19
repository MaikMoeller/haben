import type { Cents } from "./money.ts";
import { type WirtschaftsjahrEinstellung, wirtschaftsjahrZu } from "./wirtschaftsjahr.ts";

/*
 * Offene Posten und das gewählte Jahr (#1110): Die drei Tabellen der offenen Posten zeigen den Stand von heute,
 * unabhängig vom gewählten Jahr. Damit beim Abschluss sichtbar ist, was aus früheren Jahren stammt, kennzeichnet
 * die Seite diese Posten und zählt sie über der Tabelle.
 *
 * Bewusst ohne Satz zur Abschlusskontrolle: Ob ein Vorjahresposten dort hingehört, hängt von der Rechtsform ab.
 * Bei GmbH und UG steht eine offene Forderung aus 2025 am 31.12.2026 in Inventar und Bilanz (§ 240 Abs. 2,
 * § 242 HGB); in der EÜR wirkt ein offener Posten gar nicht auf den Gewinn (§ 4 Abs. 3, § 11 EStG).
 */

/** Was die Kennzeichnung je Posten braucht: Datum der Entstehung und der noch offene Betrag */
export interface VorjahresPosten {
  date: string;
  open: Cents;
}

export interface VorjahresStand {
  /** Zahl der offenen Posten mit Datum vor dem gewählten Jahr */
  anzahl: number;
  /** Summe ihrer offenen Beträge */
  betrag: Cents;
  /** Zeile über der Tabelle; null, wenn nichts aus früheren Jahren offen ist */
  text: string | null;
}

/**
 * Jahr der Bücher eines Datums (JJJJ-MM-TT), also sein Wirtschaftsjahr (#2880); 0, wenn keins dasteht – das gehört dann
 * zu keinem Jahr
 */
export function jahrVonDatum(datum: string, einstellung: WirtschaftsjahrEinstellung): number {
  const jahr = Number(datum.slice(0, 4));
  if (!Number.isInteger(jahr) || jahr <= 0) return 0;
  return /^\d{4}-\d{2}-\d{2}/.test(datum) ? wirtschaftsjahrZu(datum.slice(0, 10), einstellung).jahr : jahr;
}

/** Liegt das Datum vor dem gewählten Jahr? Ein Datum im gewählten Jahr selbst zählt nicht. */
export function istVorjahr(datum: string, jahr: number, einstellung: WirtschaftsjahrEinstellung): boolean {
  const eigenes = jahrVonDatum(datum, einstellung);
  return eigenes > 0 && eigenes < jahr;
}

/** Kennzeichnung in der Zeile, etwa „aus 2025“; null im gewählten Jahr */
export function vorjahresVermerk(datum: string, jahr: number, einstellung: WirtschaftsjahrEinstellung): string | null {
  return istVorjahr(datum, jahr, einstellung) ? `aus ${jahrVonDatum(datum, einstellung)}` : null;
}

/** Zählt und summiert, was vor dem gewählten Jahr entstanden und noch offen ist */
export function vorjahresStand(posten: readonly VorjahresPosten[], jahr: number, einstellung: WirtschaftsjahrEinstellung): VorjahresStand {
  const vorjahre = posten.filter((p) => istVorjahr(p.date, jahr, einstellung));
  return {
    anzahl: vorjahre.length,
    betrag: vorjahre.reduce((summe, p) => summe + p.open, 0),
    text: vorjahresText(vorjahre.length),
  };
}

function vorjahresText(anzahl: number): string | null {
  if (anzahl === 0) return null;
  return anzahl === 1 ? "1 offener Posten aus einem früheren Jahr" : `${anzahl} offene Posten aus früheren Jahren`;
}
