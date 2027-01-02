import { formatKm, GAP_LABEL, TRIP_KIND_LABEL, TRIP_KINDS, type TripKind, type TripSpan } from "@haben/core";
import { normalizeText } from "../text.ts";
import { type ColumnMapping, type ImportField, normalizeColumnName, rowReader, withoutFormulaGuard } from "./mapping.ts";
import type { RowCandidate } from "./plan.ts";
import type { CsvTable } from "./read.ts";
import { type Parsed, parseImportDate } from "./values.ts";

/**
 * Fahrten aus CSV (docs/csv-import-fahrten.md): aus dem Export einer Fahrtenbuch-App, aus einer Tabelle oder aus dem eigenen
 * Export von Haben (trip-log-export.ts in @haben/core). Jede Zeile braucht den Kilometerstand zu Beginn und am Ende; nur an
 * ihm erkennt Haben Lücken und Überschneidungen.
 */
export const TRIP_FIELDS = [
  {
    key: "licensePlate",
    label: "Kennzeichen",
    hint: "Ohne diese Spalte wählst du ein Fahrzeug für die ganze Datei",
    aliases: ["Kennzeichen", "Amtliches Kennzeichen", "Kfz-Kennzeichen", "Nummernschild"],
  },
  { key: "startDate", label: "Beginn", hint: "TT.MM.JJJJ oder TT.MM.JJ", aliases: ["Beginn", "Start", "Startdatum", "Datum", "Datum Beginn", "Datum Start"] },
  { key: "endDate", label: "Ende", hint: "leer = wie Beginn", aliases: ["Ende", "Enddatum", "Datum Ende"] },
  {
    key: "startKm",
    label: "Kilometerstand zu Beginn",
    hint: "ganze Kilometer",
    aliases: ["Kilometerstand Beginn", "Kilometerstand zu Beginn", "Kilometerstand Start", "km-Stand Beginn", "km-Stand Start", "km von", "Start km"],
  },
  {
    key: "endKm",
    label: "Kilometerstand am Ende",
    hint: "ganze Kilometer",
    aliases: ["Kilometerstand Ende", "Kilometerstand am Ende", "km-Stand Ende", "km bis", "Ende km"],
  },
  { key: "kind", label: "Art", hint: "Geschäftlich, Arbeitsweg, Privat oder Kilometerstand", aliases: ["Art", "Fahrtart", "Art der Fahrt", "Kategorie"] },
  {
    key: "destination",
    label: "Ziel",
    hint: "Pflicht bei betrieblichen Fahrten",
    aliases: ["Ziel", "Reiseziel", "Zielort", "Zieladresse", "End-Adresse", "Endadresse"],
  },
  { key: "purpose", label: "Zweck", hint: "Pflicht bei betrieblichen Fahrten", aliases: ["Zweck", "Reisezweck", "Anlass", "Zweck der Fahrt"] },
  { key: "partner", label: "Geschäftspartner", aliases: ["Geschäftspartner", "Partner", "Kunde", "Besuchte Person", "Besuchte Firma"] },
  { key: "detour", label: "Umweg", aliases: ["Umweg", "Umweg über", "Reiseroute"] },
  { key: "reversedOn", label: "Storniert am", hint: "Zeilen mit einem Eintrag überspringt Haben", aliases: ["Storniert am"] },
] as const satisfies readonly ImportField[];

/** Was zur Art nicht gespeichert wird, ist leer: Zur Privatfahrt gehören nur Tage und Kilometer */
export interface TripRow extends TripSpan {
  /** Wie in der Datei; leer, wenn die Spalte nicht zugeordnet ist */
  licensePlate: string;
  kind: TripKind;
  destination: string;
  detour: string;
  purpose: string;
  partner: string;
}

const KINDS = new Map<string, TripKind>([
  ...TRIP_KINDS.map((kind) => [normalizeColumnName(TRIP_KIND_LABEL[kind]), kind] as const),
  ["geschaeftlich", "betrieblich"],
  ["betrieblich", "betrieblich"],
  ["arbeitsweg", "betriebsstaette"],
  ["privat", "privat"],
]);

/** Nur ganze Bezeichnungen: „nicht betrieblich“ enthält „betrieblich“ und meint das Gegenteil */
function parseKind(raw: string): Parsed<TripKind> {
  if (!raw) return { ok: false, error: "Art fehlt" };
  const kind = KINDS.get(normalizeColumnName(raw));
  return kind
    ? { ok: true, value: kind }
    : { ok: false, error: `Art: „${raw}“; möglich sind Geschäftlich, Betrieblich, Arbeitsweg, Privat und ${Object.values(TRIP_KIND_LABEL).join(", ")}` };
}

/** Mit zweistelligem Jahr als 20xx: Anders als bei Anlagen (parseImportDate) liegt keine Fahrt in Haben vor 2000 */
function parseTripDate(raw: string, label: string): Parsed<string> {
  if (!raw) return { ok: false, error: `${label} fehlt` };
  return parseImportDate(raw.replace(/^(\d{1,2}\.\d{1,2})\.(\d{2})$/, "$1.20$2"), label);
}

/** „48.254“, „48254“ oder „48.254 km“, höchstens 9.999.999 */
function parseKm(raw: string, label: string): Parsed<number> {
  if (!raw) return { ok: false, error: `${label} fehlt` };
  // Ohne `\s*` im Ausdruck: Bei viel Leerraum mitten in der Zelle wüchse die Laufzeit quadratisch
  const digits = raw.replace(/km$/i, "").trimEnd();
  const km = /^(?:\d{1,7}|\d{1,3}(?:\.\d{3}){1,2})$/.test(digits) ? Number(digits.replaceAll(".", "")) : Number.NaN;
  return km <= 9_999_999 ? { ok: true, value: km } : { ok: false, error: `${label}: „${raw}“ ist kein Kilometerstand in ganzen Kilometern wie 48.254` };
}

type Reader = ReturnType<typeof rowReader>;

/** Zeilen, hinter denen keine Fahrt steht: kein Fehler, aber auch kein Eintrag */
function skipReason(read: Reader, kind: Parsed<TripKind>, startKm: Parsed<number>, endKm: Parsed<number>): string | undefined {
  if (read.raw("reversedOn")) return "Im Export storniert";
  if (normalizeColumnName(read.raw("kind")) === normalizeColumnName(GAP_LABEL)) return "Lücke aus dem Export, keine Fahrt";
  const noDistance = startKm.ok && endKm.ok && startKm.value === endKm.value;
  return noDistance && kind.ok && kind.value !== "stand" ? "0 km: Am Kilometerstand ändert sich nichts" : undefined;
}

/** Die Angaben, die Haben zur Art speichert, wie im Formular (trip-schema.ts); alles andere aus der Datei bleibt draußen */
function textsFor(kind: TripKind, read: Reader): Pick<TripRow, "destination" | "detour" | "purpose" | "partner"> {
  const text = (key: string) => normalizeText(withoutFormulaGuard(read.text(key)));
  const none = { destination: "", detour: "", purpose: "", partner: "" };
  if (kind === "privat" || kind === "stand") return none;
  if (kind === "betriebsstaette") return { ...none, destination: text("destination") };
  const texts = { destination: text("destination"), detour: text("detour"), purpose: text("purpose"), partner: text("partner") };
  if (!texts.destination) read.errors.push("Ziel fehlt");
  if (!texts.purpose) read.errors.push("Zweck fehlt");
  return texts;
}

/** Kennzeichen, Tage, Kilometer und Art; Ziel und Zweck braucht es zum Wiederfinden nicht */
function rowTitle(read: Reader, startKm: Parsed<number>, endKm: Parsed<number>): string {
  const range = (from: string, to: string) => [...new Set([from, to])].filter(Boolean).join(" bis ");
  const km = (parsed: Parsed<number>, key: string) => (parsed.ok ? formatKm(parsed.value) : read.raw(key));
  const parts = [
    read.raw("licensePlate"),
    range(read.raw("startDate"), read.raw("endDate")),
    range(km(startKm, "startKm"), km(endKm, "endKm")),
    read.raw("kind"),
  ];
  return parts.filter(Boolean).join(" · ") || "(leere Zeile)";
}

function tripCandidate(line: number, read: Reader): RowCandidate<TripRow> {
  const kind = parseKind(read.raw("kind"));
  const startDate = parseTripDate(read.raw("startDate"), "Beginn");
  const endDate = read.raw("endDate") ? parseTripDate(read.raw("endDate"), "Ende") : startDate;
  const startKm = parseKm(read.raw("startKm"), "Kilometerstand zu Beginn");
  const reading = kind.ok && kind.value === "stand" && !read.raw("endKm");
  const endKm = reading ? startKm : parseKm(read.raw("endKm"), "Kilometerstand am Ende");
  const base = { line, title: rowTitle(read, startKm, endKm), keys: [] };
  // Verschobene Werte zuerst: Dann stünde auch der Grund zum Überspringen in der falschen Spalte
  const skip = read.errors.length === 0 ? skipReason(read, kind, startKm, endKm) : undefined;
  if (skip) return { ...base, value: null, errors: [], skip };

  const texts = kind.ok ? textsFor(kind.value, read) : null;
  const failed = [startDate, endDate, startKm, endKm, kind].flatMap((parsed) => (parsed.ok ? [] : [parsed.error]));
  const errors = [...read.errors, ...new Set(failed)];
  const moved = (from: Parsed<unknown>, to: Parsed<unknown>) => from.ok && to.ok && from.value !== to.value;
  if (kind.ok && kind.value === "stand" && (moved(startDate, endDate) || moved(startKm, endKm))) {
    errors.push("Ein Kilometerstand hat nur einen Tag und einen Stand; Beginn und Ende müssen gleich sein");
  }
  const complete = errors.length === 0 && kind.ok && texts && startDate.ok && endDate.ok && startKm.ok && endKm.ok;
  const value = complete
    ? {
        licensePlate: read.raw("licensePlate"),
        kind: kind.value,
        startDate: startDate.value,
        endDate: endDate.value,
        startKm: startKm.value,
        endKm: endKm.value,
        ...texts,
      }
    : null;
  return { ...base, value, errors };
}

/** Zeilen der Datei als Fahrten; welches Fahrzeug gemeint ist und ob es sie schon gibt, prüft das Fahrtenbuch */
export const tripCandidates = (table: CsvTable, mapping: ColumnMapping): RowCandidate<TripRow>[] =>
  table.rows.map((row) => tripCandidate(row.line, rowReader(row, mapping, TRIP_FIELDS, table.header.length)));
