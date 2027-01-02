import { addDays, invoiceDueDate } from "./holidays.ts";
import type { PlaceholderCatalog } from "./placeholders.ts";
import type { Bundesland } from "./steuernummer.ts";
import { recurrenceParts } from "./recurrence.ts";

/**
 * Wiederkehrende Rechnungen: Intervall, nächstes Datum, Leistungszeitraum und Platzhalter im Text. Termine für
 * Rechnungen und Dauerbelege (dauerbeleg.ts) mit einer Dauer nach ISO 8601 (recurrence.ts, #1691).
 */
/**
 * Leistungszeitraum der Rechnung, bis auf „ab“ und „vortag“ in ganzen Kalendermonaten: laufend = ab dem Monat des Rechnungsdatums
 * (Vorauszahlung), ab = ab dem Rechnungsdatum bis zum Tag vor dem nächsten Termin (Vertrag ab Monatsmitte, #4581),
 * folgend = ab dem Monat danach (Vorauszahlung mit Vorlauf: Rechnung im Dezember für Januar), vorher = die Monate davor
 * (Abrechnung), vortag = ab dem vorigen Termin bis zum Tag vor dem Rechnungsdatum (Abrechnung eines Vertrags ab
 * Monatsmitte, #4633), bis = die Monate bis einschließlich Rechnungsmonat (Abrechnung zum Ende des Zeitraums, #2516),
 * keiner = ohne.
 */
export const SERVICE_PERIOD_MODES = {
  laufend: { label: "Laufender Zeitraum", description: "Ab dem Rechnungsmonat, etwa bei Vorauszahlung." },
  ab: { label: "Ab Rechnungsdatum", description: "Auf den Tag genau, bis zum Tag vor dem nächsten Termin." },
  folgend: { label: "Folgender Zeitraum", description: "Ab dem Monat nach dem Rechnungsmonat, etwa bei Vorauszahlung mit Vorlauf." },
  vorher: { label: "Vergangener Zeitraum", description: "Die Monate vor dem Rechnungsmonat, etwa zur Abrechnung." },
  vortag: { label: "Bis zum Vortag", description: "Auf den Tag genau ab dem vorigen Termin, etwa bei einem Vertrag ab Monatsmitte." },
  bis: { label: "Bis zum Rechnungsmonat", description: "Die Monate bis einschließlich Rechnungsmonat." },
  keiner: { label: "Kein Leistungszeitraum", description: "Als Leistungsdatum gilt das Rechnungsdatum." },
} as const;

export type ServicePeriodMode = keyof typeof SERVICE_PERIOD_MODES;

/** Die Modi in der Reihenfolge der Auswahl; Spalte recurring_invoices.service_period und REST-API */
export const SERVICE_PERIOD_KEYS = Object.keys(SERVICE_PERIOD_MODES) as [ServicePeriodMode, ...ServicePeriodMode[]];

/** Bezeichnung und Beschreibung eines Modus in der Auswahl */
export type ServicePeriodChoice = { label: string; description: string };

/**
 * Bezeichnungen für ein Intervall: bei Wochen ab dem Rechnungsdatum, ab dem nächsten Termin, die Wochen davor bzw. bis
 * zum Rechnungsdatum
 */
export function servicePeriodModes(recurrence: string): Record<ServicePeriodMode, ServicePeriodChoice> {
  if (recurrenceParts(recurrence).weeks === null) return SERVICE_PERIOD_MODES;
  return {
    laufend: { label: "Laufender Zeitraum", description: "Ab dem Rechnungsdatum, etwa bei Vorauszahlung." },
    ab: { label: "Ab Rechnungsdatum", description: "Bei Wochen dasselbe wie der laufende Zeitraum." },
    folgend: { label: "Folgender Zeitraum", description: "Ab dem nächsten Rechnungstermin, etwa bei Vorauszahlung mit Vorlauf." },
    vorher: { label: "Vergangener Zeitraum", description: "Die Wochen vor dem Rechnungsdatum, etwa zur Abrechnung." },
    vortag: { label: "Bis zum Vortag", description: "Bei Wochen dasselbe wie der vergangene Zeitraum." },
    bis: { label: "Bis zum Rechnungsdatum", description: "Die Tage bis einschließlich Rechnungsdatum." },
    keiner: SERVICE_PERIOD_MODES.keiner,
  };
}

function utcDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  // Date.UTC behandelt die Jahre 0 bis 99 als 1900 bis 1999.
  date.setUTCFullYear(year, monthIndex, day);
  return date;
}

const datePart = (date: Date) => date.toISOString().split("T", 1)[0]!;
const iso = (year: number, monthIndex: number, day: number) => datePart(utcDate(year, monthIndex, day));
const daysInMonth = (year: number, monthIndex: number) => utcDate(year, monthIndex + 1, 0).getUTCDate();

/**
 * Datum plus Monate, am Ankertag: Tag 31 wird im Februar zum 28. (bzw. 29.) und im März wieder zum 31.
 */
export function addMonthsAnchored(date: string, months: number, anchorDay: number): string {
  const year = Number(date.slice(0, 4));
  const monthIndex = Number(date.slice(5, 7)) - 1 + months;
  const targetYear = year + Math.floor(monthIndex / 12);
  const targetMonth = ((monthIndex % 12) + 12) % 12;
  return iso(targetYear, targetMonth, Math.min(anchorDay, daysInMonth(targetYear, targetMonth)));
}

/** Modi, die bei Monaten in ganzen Kalendermonaten rechnen */
type CalendarPeriodMode = Exclude<ServicePeriodMode, "ab" | "vortag">;

/** Erster Monat des Leistungszeitraums, in Monaten ab dem Rechnungsmonat */
const startMonthOffset = (mode: Exclude<CalendarPeriodMode, "keiner">, interval: number) =>
  ({ laufend: 0, folgend: 1, vorher: -interval, bis: 1 - interval })[mode];

export function servicePeriodFor(issueDate: string, interval: number, mode: CalendarPeriodMode): { from: string; to: string } | null {
  if (mode === "keiner") return null;
  const year = Number(issueDate.slice(0, 4));
  const month = Number(issueDate.slice(5, 7)) - 1;
  const startMonth = month + startMonthOffset(mode, interval);
  const startYear = year + Math.floor(startMonth / 12);
  const start = ((startMonth % 12) + 12) % 12;
  const endMonth = start + interval - 1;
  const endYear = startYear + Math.floor(endMonth / 12);
  const end = endMonth % 12;
  return { from: iso(startYear, start, 1), to: iso(endYear, end, daysInMonth(endYear, end)) };
}

/** Termin nach dem angegebenen: Monate am Ankertag, Wochen plus 7, 14 oder 28 Tage */
export function nextRecurrenceDate(date: string, recurrence: string, anchorDay: number): string {
  return nthRecurrenceDate(date, recurrence, anchorDay, 1);
}

/** Der n-te Termin nach dem Start (n = 0: der Start, negativ: davor), ohne Zwischenschritte: Monate am Ankertag, Wochen in Tagen */
export function nthRecurrenceDate(start: string, recurrence: string, anchorDay: number, n: number): string {
  const { weeks, months } = recurrenceParts(recurrence);
  return weeks === null ? addMonthsAnchored(start, months * n, anchorDay) : addDays(start, 7 * weeks * n);
}

/**
 * Ankertag nach einer Änderung an Termin oder Intervall. Bleibt der Termin einer Monatsvorlage, bleibt auch ihr Ankertag:
 * Sonst würde aus dem Monatsletzten nach dem Speichern am 30.11. der 30. Wochenläufe schieben nur den Termin, deshalb
 * zählt nach Wochen der Tag des Termins.
 */
export function recurringAnchorDay(previous: { nextDate: string; recurrence: string; anchorDay: number }, nextDate: string): number {
  const wasWeekly = recurrenceParts(previous.recurrence).weeks !== null;
  return wasWeekly || nextDate !== previous.nextDate ? Number(nextDate.slice(8, 10)) : previous.anchorDay;
}

/**
 * Leistungszeitraum einer Rechnung. „ab“ endet am Tag vor dem nächsten Termin und braucht dafür den Ankertag: Vom 28.02.
 * geht es bei Ankertag 31 bis zum 30.03., damit sich die Zeiträume lückenlos anschließen. „vortag“ beginnt ebenso am
 * vorigen Termin, berechnet aus Intervall und Ankertag, auch bei der ersten Rechnung.
 * Sonst Monate wie servicePeriodFor; Wochen: laufend = die Tage ab dem Rechnungsdatum, folgend = die Tage ab dem nächsten
 * Termin, vorher = die Tage bis zum Vortag, bis = die Tage bis einschließlich Rechnungsdatum.
 */
export function invoiceServicePeriod(
  issueDate: string,
  recurrence: string,
  mode: ServicePeriodMode,
  anchorDay = Number(issueDate.slice(8, 10)),
): { from: string; to: string } | null {
  if (mode === "ab") return { from: issueDate, to: addDays(nextRecurrenceDate(issueDate, recurrence, anchorDay), -1) };
  if (mode === "vortag") return { from: nthRecurrenceDate(issueDate, recurrence, anchorDay, -1), to: addDays(issueDate, -1) };
  const { weeks, months } = recurrenceParts(recurrence);
  if (weeks === null) return servicePeriodFor(issueDate, months, mode);
  if (mode === "keiner") return null;
  const days = 7 * weeks;
  // Erster Tag in Tagen ab dem Rechnungsdatum; folgend beginnt ein ganzes Intervall später, am nächsten Termin
  const start = { laufend: 0, folgend: days, vorher: -days, bis: 1 - days }[mode];
  return { from: addDays(issueDate, start), to: addDays(issueDate, start + days - 1) };
}

export const RECURRING_DATE_MIN = "0001-01-01";
export const RECURRING_DATE_MAX = "9999-12-31";

/** Datumsfelder und REST verwenden vierstellige Jahre, Postgres kennt kein Jahr 0000. */
export function isRecurringCalendarDate(value: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value < RECURRING_DATE_MIN || value > RECURRING_DATE_MAX) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && datePart(date) === value;
}

/** Fälligkeit wie auf der Rechnung, sofern sie in den vierstelligen Kalender passt. */
export function invoiceRecurrenceDueDate(date: string, paymentTermDays: number, bundesland: Bundesland | null): string | null {
  const due = invoiceDueDate(date, paymentTermDays, bundesland);
  return isRecurringCalendarDate(due) ? due : null;
}

export const RECURRING_DUE_DATE_ERROR = "Das Zahlungsziel führt zu einer Fälligkeit außerhalb des darstellbaren Kalenders.";
export const RECURRING_CALENDAR_ERROR = "Der Folgetermin oder Leistungszeitraum liegt außerhalb des darstellbaren Kalenders.";

/** Termin und Leistungszeitraum für Vorschau und Lauf. Am Ende des Kalenders kann der Folgetermin fehlen. */
export function invoiceRecurrenceSchedule(date: string, recurrence: string, mode: ServicePeriodMode, anchorDay = Number(date.slice(8, 10))) {
  if (!isRecurringCalendarDate(date)) return null;
  const period = invoiceServicePeriod(date, recurrence, mode, anchorDay);
  if (period && (!isRecurringCalendarDate(period.from) || !isRecurringCalendarDate(period.to))) return null;
  const next = nextRecurrenceDate(date, recurrence, anchorDay);
  return { period, nextDate: isRecurringCalendarDate(next) ? next : null };
}

/** Alle fälligen Termine einer Vorlage bis einschließlich heute, höchstens bis zum Enddatum */
export function recurrenceDueDates(nextDate: string, recurrence: string, anchorDay: number, today: string, endDate: string | null): string[] {
  const dates: string[] = [];
  let date = nextDate;
  while (date <= today && (!endDate || date <= endDate) && dates.length < 120 && isRecurringCalendarDate(date)) {
    dates.push(date);
    date = nextRecurrenceDate(date, recurrence, anchorDay);
  }
  return dates;
}

const monthName = (date: string) => new Intl.DateTimeFormat("de-DE", { month: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/**
 * Platzhalter für den Zeitraum, die `fillPlaceholders` ersetzt: in den Texten wiederkehrender Rechnungen und in
 * Vertragsnummer und Notiz eines Dauerbelegs (dauerbeleg.ts). Katalog fürs Feld (PlaceholderField in apps/web).
 */
export const RECURRING_PLACEHOLDERS = {
  monat: { label: "Monat", group: "Zeitraum", description: "z. B. November" },
  jahr: { label: "Jahr", group: "Zeitraum", description: "z. B. 2026" },
  quartal: { label: "Quartal", group: "Zeitraum", description: "z. B. Q4" },
  zeitraum: {
    label: "Zeitraum",
    group: "Zeitraum",
    description: "z. B. November 2026, Oktober – Dezember 2026 oder mit Tagen 23.11.2026 – 29.11.2026",
  },
} as const satisfies PlaceholderCatalog;

/**
 * Ersetzt die Platzhalter. Bezug ist der Leistungszeitraum, ohne Leistungszeitraum das Rechnungsdatum.
 */
export function fillPlaceholders(text: string, reference: { from: string; to: string }): string {
  const fromYear = reference.from.slice(0, 4);
  const toYear = reference.to.slice(0, 4);
  const sameMonth = reference.from.slice(0, 7) === reference.to.slice(0, 7);
  const toYearNum = Number(toYear);
  const toMonthIndex = Number(reference.to.slice(5, 7)) - 1;
  // Ganze Monate (oder nur ein Datum) als Monatsnamen, Wochen und angebrochene Monate mit Tagen
  const wholeMonths = reference.from.endsWith("-01") && Number(reference.to.slice(8, 10)) === daysInMonth(toYearNum, toMonthIndex);
  const day = (date: string) => date.split("-").reverse().join(".");
  const zeitraum =
    reference.from !== reference.to && !wholeMonths
      ? `${day(reference.from)} – ${day(reference.to)}`
      : sameMonth
        ? `${monthName(reference.from)} ${fromYear}`
        : fromYear === toYear
          ? `${monthName(reference.from)} – ${monthName(reference.to)} ${toYear}`
          : `${monthName(reference.from)} ${fromYear} – ${monthName(reference.to)} ${toYear}`;
  const quartal = `Q${Math.floor((Number(reference.from.slice(5, 7)) - 1) / 3) + 1}`;
  return text
    .replaceAll("{monat}", monthName(reference.from))
    .replaceAll("{jahr}", fromYear)
    .replaceAll("{quartal}", quartal)
    .replaceAll("{zeitraum}", zeitraum);
}
