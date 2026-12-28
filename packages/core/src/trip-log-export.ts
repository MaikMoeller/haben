import { toCsv } from "./money.ts";
import { isLateTrip, TRIP_KIND_LABEL, type TripLogEntry, tripLogLines, type TripLogReport, type TripSpan } from "./trip-log.ts";

/*
 * Fahrtenbuch als CSV (#1092), für Download und Jahresarchiv. Stornierte Einträge und Lücken stehen darin wie auf der Seite.
 */

const COLUMNS = [
  "Beginn",
  "Ende",
  "Art",
  "Ziel",
  "Umweg",
  "Zweck",
  "Geschäftspartner",
  "Kilometerstand Beginn",
  "Kilometerstand Ende",
  "Kilometer",
  "Erfasst am",
  "Spät erfasst",
  "Storniert am",
  "Eintrag-ID",
];

/** Art einer Lücke in CSV, PDF und auf der Seite */
export const GAP_LABEL = "Ohne Aufzeichnung";

/** Als Text: toCsv schreibt Zahlen als Cent */
const km = ({ startKm, endKm }: TripSpan, counts = true) => [String(startKm), String(endKm), counts ? String(endKm - startKm) : ""];

const entryRow = (entry: TripLogEntry): string[] => [
  entry.startDate,
  entry.endDate,
  TRIP_KIND_LABEL[entry.kind],
  entry.destination,
  entry.detour,
  entry.purpose,
  entry.partner,
  // Ohne Kilometer bei einer stornierten Fahrt stimmt die Summe der Spalte
  ...km(entry, entry.reversedOn === null),
  entry.recordedOn,
  isLateTrip(entry) ? "ja" : "nein",
  entry.reversedOn ?? "",
  entry.id,
];

const gapRow = (gap: TripSpan): string[] => [gap.startDate, gap.endDate, GAP_LABEL, "", "", "", "", ...km(gap), "", "", "", ""];

/** Semikolon, UTF-8 mit BOM, Tage als JJJJ-MM-TT wie die übrigen Exporte */
export function tripLogCsv({ entries, summary }: TripLogReport): string {
  return toCsv([COLUMNS, ...tripLogLines(entries, summary.gaps).map((line) => (line.type === "gap" ? gapRow(line.gap) : entryRow(line.entry)))]);
}
