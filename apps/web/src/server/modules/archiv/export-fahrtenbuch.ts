import { periodLabel, toCsv } from "@haben/core";
import { tripLogPostingsOfYear, tripLogsOfYear } from "../fahrtenbuch/index.ts";
import { safeName, uniquePath } from "./export-paths.ts";
import type { ArchiveFile } from "./export-zip.ts";

const encoder = new TextEncoder();
const POSTINGS_PATH = "fahrtenbuch/privatanteil";

/** fahrtenbuch/<Bezeichnung-Kennzeichen>.csv und .pdf (#1092), je Fahrzeug mit Einträgen im Jahr */
export async function* tripLogFiles(year: number, problems: string[], heute: string): AsyncGenerator<ArchiveFile> {
  // uniquePath vergleicht ohne Groß- und Kleinschreibung: Ein Fahrzeug „Privatanteil“ bekommt eine Nummer
  const used = new Set([POSTINGS_PATH]);
  for await (const { vehicle, csv, pdf } of tripLogsOfYear(year, heute)) {
    const path = uniquePath(used, `fahrtenbuch/${safeName(`${vehicle.name}-${vehicle.licensePlate}`, 80, "Fahrzeug")}`);
    yield { path: `${path}.csv`, content: encoder.encode(csv), compress: true };
    // Ein PDF, das sich nicht setzen lässt, hält das Archiv nicht auf; die Zeilen stehen in der CSV
    try {
      yield { path: `${path}.pdf`, content: pdf(), compress: false };
    } catch (error) {
      problems.push(`Fahrtenbuch ${vehicle.licensePlate} ${year}: PDF nicht erstellt – ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

const POSTING_COLUMNS = [
  "Zeitraum",
  "Buchungsdatum",
  "Fahrzeug",
  "Kennzeichen",
  "Kilometer",
  "Betriebliche Kilometer",
  "Laufende Kosten mit Vorsteuer",
  "Laufende Kosten ohne Vorsteuer",
  "Leasing mit Vorsteuer",
  "Leasing ohne Vorsteuer",
  "AfA",
  "Ansatz AfA und Leasing in %",
  "Anschaffungskosten für die Umsatzsteuer",
  "Entnahme",
  "Bemessungsgrundlage",
  "Umsatzsteuer",
  "Herkunft der Kosten",
  "Storno",
  "Buchungs-ID",
];

/** fahrtenbuch/privatanteil.csv: gebuchte Privatanteile mit ihrer Rechnung (#1092); null ohne Buchung im Jahr */
export async function tripLogPostingsFile(year: number): Promise<ArchiveFile | null> {
  const rows = await tripLogPostingsOfYear(year);
  if (rows.length === 0) return null;
  const lines = rows.map(({ posting: p, name, licensePlate, date }) => [
    periodLabel(p),
    date,
    name,
    licensePlate,
    String(p.totalKm),
    String(p.businessKm),
    p.runningWithVat,
    p.runningWithoutVat,
    p.leasingWithVat,
    p.leasingWithoutVat,
    p.depreciation,
    String(p.costShare / 100),
    p.acquisition,
    p.withdrawal,
    p.vatBase,
    p.vat,
    p.note,
    p.reversesId ? "ja" : "nein",
    p.entryId,
  ]);
  return { path: `${POSTINGS_PATH}.csv`, content: encoder.encode(toCsv([POSTING_COLUMNS, ...lines])), compress: true };
}
