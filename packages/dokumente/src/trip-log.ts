import {
  bwaZeitraumText,
  formatKm,
  formatPercent,
  GAP_LABEL,
  isLateTrip,
  LATE_AFTER_DAYS,
  TRIP_KIND_LABEL,
  tripLogCovered,
  type TripLogEntry,
  tripLogLines,
  type TripLogReport,
  type TripSpan,
  VEHICLE_ASSIGNMENT_LABEL,
} from "@haben/core";
import { formatDate } from "./format.ts";
import { renderBlattPdf } from "./pdf.ts";
import { printableText } from "./printable-text.ts";

/*
 * Fahrtenbuch als PDF/A-3b (#1092), quer auf A4: Kopf mit Fahrzeug, Kilometern je Art und Anteil, darunter die Einträge des
 * Zeitraums mit Stornos und Lücken. Gerechnet wird in @haben/core (trip-log.ts); hier wird nur formatiert.
 */

const days = ({ startDate, endDate }: TripSpan) => (startDate === endDate ? formatDate(startDate) : `${formatDate(startDate)} bis ${formatDate(endDate)}`);

const number = (km: number) => km.toLocaleString("de-DE");

const note = (entry: TripLogEntry): string => {
  if (entry.reversedOn) return `storniert am ${formatDate(entry.reversedOn)}`;
  return isLateTrip(entry) ? "spät erfasst" : "";
};

type Row = (string | string[])[];

const entryRow = (entry: TripLogEntry): Row => [
  days(entry),
  TRIP_KIND_LABEL[entry.kind],
  [...(entry.destination ? [printableText(entry.destination)] : []), ...(entry.detour ? [`Umweg: ${printableText(entry.detour)}`] : [])],
  printableText(entry.purpose),
  printableText(entry.partner),
  number(entry.startKm),
  number(entry.endKm),
  entry.reversedOn ? "" : number(entry.endKm - entry.startKm),
  formatDate(entry.recordedOn),
  note(entry),
];

const gapRow = (gap: TripSpan): Row => [days(gap), GAP_LABEL, [], "", "", number(gap.startKm), number(gap.endKm), number(gap.endKm - gap.startKm), "", ""];

const notes = (commuteIsBusiness: boolean) => [
  "Sortiert nach Kilometerstand. Mit dem Erfassen ist ein Eintrag fest. Geändert wird er nicht, sondern storniert und neu eingetragen; beide stehen hier. Stornierte Einträge zählen nicht mit.",
  commuteIsBusiness
    ? "Der betriebliche Anteil sind die betrieblichen Fahrten und die Wege zur Betriebsstätte geteilt durch alle Kilometer. Kilometer ohne Aufzeichnung zählen als nicht betrieblich."
    : "Der betriebliche Anteil sind die betrieblichen Fahrten geteilt durch alle Kilometer. Wege zur Betriebsstätte zählen nicht dazu, sie gehören beim Dienstwagen zum Arbeitslohn. Kilometer ohne Aufzeichnung zählen als nicht betrieblich.",
  `„Spät erfasst“ heißt: mehr als ${LATE_AFTER_DAYS} Tage nach dem Ende der Fahrt.`,
];

/** Druckfertige Texte für templates/fahrtenbuch.typ */
export function tripLogPdfData({ firma: company, vehicle, zeitraum, stand, entries, summary }: TripLogReport) {
  const title = `Fahrtenbuch ${bwaZeitraumText(zeitraum)}`;
  const firma = printableText(company);
  const plate = printableText(vehicle.licensePlate);
  const { km, unrecorded, total, businessShare } = summary;
  return {
    docTitle: [title, plate, firma].filter(Boolean).join(" "),
    author: firma,
    title,
    firma,
    vehicle: `${printableText(vehicle.name)}, Kennzeichen ${plate}, ${VEHICLE_ASSIGNMENT_LABEL[vehicle.assignment].replace(/^./, (c) => c.toLowerCase())}`,
    covered: tripLogCovered(summary),
    figures: [
      { label: "Betriebliche Fahrten", value: formatKm(km.betrieblich) },
      { label: "Wege zur Betriebsstätte", value: formatKm(km.betriebsstaette) },
      { label: "Privatfahrten", value: formatKm(km.privat) },
      { label: GAP_LABEL, value: formatKm(unrecorded) },
      { label: "Gesamt", value: formatKm(total) },
      { label: "Betrieblicher Anteil", value: businessShare === null ? "–" : formatPercent(businessShare) },
    ],
    // Vor dem Ende des Zeitraums kann noch etwas dazukommen
    preliminary: stand <= zeitraum.bis ? `Vorläufig, Stand ${formatDate(stand)}: Der Zeitraum ist noch nicht zu Ende.` : null,
    columns: ["Datum", "Art", "Ziel", "Zweck", "Geschäftspartner", "km Beginn", "km Ende", "Kilometer", "Erfasst am", "Hinweis"],
    rows: tripLogLines(entries, summary.gaps).map((line) => (line.type === "gap" ? gapRow(line.gap) : entryRow(line.entry))),
    empty: entries.length === 0 ? "Keine Einträge im Zeitraum." : null,
    notes: notes(summary.commuteIsBusiness),
    created: `Erstellt am ${formatDate(stand)}`,
  };
}

export function buildTripLogPdf(report: TripLogReport): Uint8Array {
  return renderBlattPdf("fahrtenbuch.typ", tripLogPdfData(report), report.stand, "Fahrtenbuch", {});
}
