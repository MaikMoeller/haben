import {
  CUSTOM_RATE_LABEL,
  CUSTOM_RATE_MAX,
  formatTaxRate,
  germanDay,
  leistungsdatum,
  isCustomRate,
  parsePercent,
  parseTaxRate,
  taxRatesOn,
  type TaxRateKind,
  type TaxRatePeriod,
  type BasisPoints,
  kalenderjahr,
} from "@haben/core";

/*
 * Logik des Steuersatz-Felds am Eingangsbeleg (#696), ohne React: welche Zeilen die Liste beim Tippen zeigt und was das
 * Verlassen des Felds übernimmt. Das Feld selbst ist components/TaxRateField.tsx.
 */

/** Eine Zeile der Liste: eine Vorgabe, ein eigener Satz des Belegs oder der getippte eigene Satz (immer zuletzt) */
export interface TaxRateRow {
  rate: BasisPoints;
  /** Zweite Zeile: „Regelsatz“, „Eigener Satz, § 24 UStG“ … */
  meta: string;
  /** Der getippte Satz, den es noch nicht gibt */
  isNew: boolean;
}

const KIND_LABELS: Record<TaxRateKind, string> = { standard: "Regelsatz", reduced: "Ermäßigt", zero: "Ohne Umsatzsteuer" };

/** Zweite Zeile einer Vorgabe; ein Satz mit begrenzter Gültigkeit nennt sie, „Regelsatz 01.07.–31.12.2020“ */
function presetMeta(entry: TaxRatePeriod): string {
  if (!entry.from || !entry.to) return KIND_LABELS[entry.kind];
  const day = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
  return `${KIND_LABELS[entry.kind]} ${day(entry.from)}–${day(entry.to)}${kalenderjahr(entry.to)}`;
}

/** Was das Feld zeigt: „19 %“, „7,8 %“ */
export const taxRateText = (rate: BasisPoints) => formatTaxRate(rate);

/** Die Zahl ohne Prozentzeichen, mit Komma: 780 → „7,8“; daran misst sich die Eingabe */
const number = (rate: BasisPoints) => taxRateText(rate).replace(/\s*%$/, "");

/** Eingabe ohne Prozentzeichen und Rand, ein Punkt als Komma */
const query = (text: string) =>
  text
    .replace(/\s*%\s*$/, "")
    .trim()
    .replace(".", ",");

/**
 * Die Sätze, aus denen das Feld wählt: die Vorgaben, die am Tag der Leistung galten (ohne 0 % bei § 13b), und die eigenen
 * Sätze, die der Beleg schon hat, etwa in der Aufteilung. Ein eigener Satz trägt sein Kennzeichen als zweite Zeile.
 */
export function taxRatePresets(options: { date: string; withoutZero?: boolean; extra?: readonly BasisPoints[] }): TaxRateRow[] {
  // withoutZero: § 13b und Erwerb, dort 19 % und 7 % unabhängig vom Datum (taxRatesOn)
  const presets = taxRatesOn(options.date, options.withoutZero);
  // Ein ungültiger Satz über 25 % steht nur im Feld, nicht als Eintrag der Liste
  const extra = [...new Set(options.extra ?? [])]
    .filter((rate) => isCustomRate(rate, options.date, options.withoutZero) && rate <= CUSTOM_RATE_MAX)
    .sort((a, b) => b - a);
  return [
    ...presets.map((entry) => ({ rate: entry.rate, meta: presetMeta(entry), isNew: false })),
    ...extra.map((rate) => ({ rate, meta: CUSTOM_RATE_LABEL, isNew: false })),
  ];
}

/**
 * Zeilen der offenen Liste. Ohne Eingabe seit dem Öffnen alle Sätze; nach dem Tippen erst die Sätze, deren Zahl mit der
 * Eingabe beginnt („1“ → 19 %), dann der getippte als eigener Satz, wenn es ihn noch nicht gibt (`eigenerSatz`).
 */
export function taxRateRows(text: string, presets: readonly TaxRateRow[], typed: boolean, allowCustom: boolean): TaxRateRow[] {
  const input = query(text);
  if (!typed || input === "") return [...presets];
  const hits = presets.filter((entry) => number(entry.rate).startsWith(input));
  const parsed = parseTaxRate(text);
  if (!allowCustom || !("rate" in parsed) || parsed.rate === 0) return hits;
  if (presets.some((entry) => entry.rate === parsed.rate)) return hits;
  return [...hits, { rate: parsed.rate, meta: "als eigenen Satz verwenden", isNew: true }];
}

export type LeaveResult = { rate: BasisPoints } | { revert: true };

/**
 * Was das Verlassen des Felds übernimmt, ohne eine Zeile zu wählen: nur, was eindeutig ist. Genau eine Vorgabe („7“ →
 * 7 %) oder ein eigener Satz, zu dem keine Vorgabe passt („7,8“, „16“), gilt. Alles andere springt still auf den vorigen
 * Satz zurück, wie in den übrigen Auswahlfeldern: leer, unverändert, nicht lesbar, über 25 % oder mehrdeutig („1“: 19 %
 * oder 1 %?). So nimmt das Feld nie still „1 %“, und es zählt keine Sätze in einer Meldung auf. Ein Satz über 25 % bleibt
 * dagegen stehen: Er ist eindeutig gemeint, aber ungültig, und das Feld zeigt ihn rot (taxRateFieldError), damit der Beleg
 * so nicht gebucht wird (Vorgabe des Maintainers).
 */
export function taxRateOnLeave(text: string, presets: readonly TaxRateRow[], current: BasisPoints | null, allowCustom: boolean): LeaveResult {
  const raw = parsePercent(text);
  if (raw !== null && raw > CUSTOM_RATE_MAX) return { rate: raw };
  const parsed = parseTaxRate(text);
  if (!("rate" in parsed)) return { revert: true };
  if (current !== null && text.trim() === taxRateText(current)) return { revert: true };
  if (presets.some((entry) => entry.rate === parsed.rate)) return { rate: parsed.rate };
  const rows = taxRateRows(text, presets, true, allowCustom);
  return rows.length === 1 && rows[0]!.rate === parsed.rate ? { rate: parsed.rate } : { revert: true };
}

/** Fehler am Feld: ein Satz über 25 % ist ungültig und bleibt rot stehen, bis er geändert wird */
export const taxRateFieldError = (rate: BasisPoints): string | null => (rate > CUSTOM_RATE_MAX ? "Höchstens 25 %." : null);

/**
 * Tag, nach dem sich die Vorgaben richten (#696): der Tag der Leistung (§ 27 Abs. 1 UStG), also Ende oder Anfang des
 * Leistungszeitraums, sonst das Belegdatum, ohne Datum heute. Wie taxRateDate am Server (buchungsreife.ts).
 */
export const taxRateDate = (f: { documentDate: string; serviceFrom: string; serviceTo: string }): string =>
  leistungsdatum({ belegdatum: f.documentDate || germanDay(new Date()), leistungVon: f.serviceFrom || null, leistungBis: f.serviceTo || null });

/**
 * Gilt die Bestätigung § 24 noch? Sie gehört dem Satz, für den der Haken gesetzt wurde (#696). Ist der eigene Satz danach
 * ein anderer, etwa 20 % statt 7,8 %, oder ändert eine neue Auslesung oder ein anderes Datum ihn, braucht es einen neuen Haken.
 */
export function averageRateConfirmed(confirmed: BasisPoints | null, rates: readonly BasisPoints[], date: string): boolean {
  const custom = rates.filter((rate) => isCustomRate(rate, date));
  return confirmed !== null && custom.length > 0 && custom.every((rate) => rate === confirmed);
}

/** Für welchen Satz ein gespeicherter Beleg bestätigt ist: sein eigener Satz am Tag der Leistung, sonst keiner */
export function confirmedRateOnLoad(averageTaxRateApplies: boolean, rates: readonly BasisPoints[], date: string): BasisPoints | null {
  if (!averageTaxRateApplies) return null;
  return rates.find((rate) => isCustomRate(rate, date)) ?? null;
}

/**
 * Sätze, deren Vorsteuer in der Summenzeile auf die Bestätigung § 24 wartet (#696): eigene Sätze am Tag der Leistung mit
 * abziehbarem Teil, ohne § 13b, solange der Haken fehlt. Ein gebuchter Beleg wartet nicht mehr: Seine Vorsteuer steht so im
 * Journal, wie sie gebucht wurde, auch wenn er vor diesem Update mit einem Satz gebucht wurde, der heute als eigener gilt.
 */
export function pendingRates(doc: {
  booked: boolean;
  confirmed: boolean;
  reverseCharge: boolean;
  date: string;
  rows: readonly { taxRate: BasisPoints; deductible: boolean }[];
}): BasisPoints[] {
  if (doc.booked || doc.confirmed || doc.reverseCharge) return [];
  return doc.rows.filter((entry) => entry.deductible && isCustomRate(entry.taxRate, doc.date)).map((entry) => entry.taxRate);
}
