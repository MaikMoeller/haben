import type { BasisPoints, Cents } from "@haben/core";
import { StatementParseError } from "./errors.ts";

/** Fasst Leerraum zusammen; Banken füllen Zeilenumbrüche im Verwendungszweck mit Leerzeichen auf. */
export function normalizeText(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function normalizeIban(value: string | undefined): string | undefined {
  const iban = (value ?? "").replace(/\s+/g, "").toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban) ? iban : undefined;
}

/** Spaltenname ohne Klammerzusatz, Gender-Stern und Satzzeichen: "Betrag (€)" → "betrag". */
export function normalizeHeader(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^()\r\n]*\)/g, "")
    .replace(/[^a-z0-9äöüß]/g, "");
}

function joinHundredths(negative: boolean, whole: string, fraction: string): number {
  const hundredths = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(hundredths)) return Number.NaN;
  return negative && hundredths !== 0 ? -hundredths : hundredths;
}

function stripAmount(input: string): { negative: boolean; body: string } {
  let body = input
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(/€|EUR/gi, "")
    .replace(/[\u2212\u2013]/g, "-");
  let negative = false;
  if (body.startsWith("-")) {
    negative = true;
    body = body.slice(1);
  } else if (body.startsWith("+")) {
    body = body.slice(1);
  } else if (body.endsWith("-")) {
    negative = true;
    body = body.slice(0, -1);
  }
  return { negative, body };
}

/**
 * Liest einen deutsch geschriebenen Betrag in Cent: "1.234,56", "-3.000,00", "4.760,00 €",
 * "23.418,72 EUR", "12,5", "100". Gibt null zurück, wenn die Eingabe kein Betrag ist.
 */
export function parseGermanAmount(input: string): Cents | null {
  return parseGermanHundredths(input);
}

/** Steuersatz in Prozent, geschrieben wie ein Betrag ohne „%“ ("19", "19,00", "5,5"), in Basispunkten. */
export function parseGermanRate(input: string): BasisPoints | null {
  return parseGermanHundredths(input);
}

function parseGermanHundredths(input: string): number | null {
  const { negative, body } = stripAmount(input);
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(body)) return null;
  const [whole = "0", fraction = ""] = body.replace(/\./g, "").split(",");
  const hundredths = joinHundredths(negative, whole, fraction);
  return Number.isNaN(hundredths) ? null : hundredths;
}

/**
 * Betrag aus der API eines Anbieters als Dezimaltext ("-12.30", "1234", "2.500") in ganzen Cent, ohne Gleitkomma (#1729).
 * Null bei anderem Aufbau (Komma, Exponent, Tausenderzeichen), bei einem Wert nach dem Cent und außerhalb der sicheren Ganzzahlen.
 */
export function apiBetragInCent(value: string): Cents | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = match[3] ?? "";
  if (/[1-9]/.test(fraction.slice(2))) return null;
  const cents = joinHundredths(match[1] === "-", match[2]!, fraction.slice(0, 2));
  return Number.isNaN(cents) ? null : cents;
}

/** Liest einen Betrag mit Dezimalpunkt in Cent: "-12.5", "1234.56", "1,234.56". */
export function parseDotAmount(input: string): Cents | null {
  const { negative, body } = stripAmount(input);
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(body)) return null;
  const [whole = "0", fraction = ""] = body.replace(/,/g, "").split(".");
  const cents = joinHundredths(negative, whole, fraction);
  return Number.isNaN(cents) ? null : cents;
}

function isValidDate(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  // Kein Buchungsjahr: Prüfung eines gültigen Datums
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/** Jahr, Monat und Tag in einer der Schreibweisen von parseDate */
function dateParts(value: string): { year: number; month: number; day: number } | null {
  // Der Offset gehört zu xs:date (CAMT); es zählt der Tag, der dasteht
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s|(?:Z|[+-]\d{2}:\d{2})$)/.exec(value);
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(value);
  if (german) return { year: Number(german[3]) + (german[3]!.length === 2 ? 2000 : 0), month: Number(german[2]), day: Number(german[1]) };
  // Swan schreibt TT/MM/JJJJ. Der Schrägstrich ist eindeutig: Punkt und ISO kommen sich
  // damit nicht in die Quere, und ein Monat über 12 schließt die US-Reihenfolge aus.
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  return slash && { year: Number(slash[3]), month: Number(slash[2]), day: Number(slash[1]) };
}

/** "01.10.26", "01.10.2026", "01/10/2026" oder "2026-10-01" (auch mit Uhrzeit oder Offset) → "2026-10-01"; sonst null. */
export function parseDate(input: string): string | null {
  const parts = dateParts(input.trim());
  if (!parts || !isValidDate(parts.year, parts.month, parts.day)) return null;
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

export function requireDate(input: string | undefined, where: string): string {
  const date = parseDate(input ?? "");
  if (!date) throw new StatementParseError(`Ungültiges Datum „${input ?? ""}“ (${where}).`);
  return date;
}

export function minMaxDate(dates: string[]): { from?: string; to?: string } {
  if (dates.length === 0) return {};
  const sorted = [...dates].sort();
  return { from: sorted[0], to: sorted[sorted.length - 1] };
}
