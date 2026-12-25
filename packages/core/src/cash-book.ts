import type { Zeitraum } from "./bwa-zeitraum.ts";
import { CASH_BOOKINGS } from "./direktbuchung.ts";
import { formatRate } from "./invoice.ts";
import { ACCOUNTS, type Kontenrahmen } from "./kontenplan.ts";
import type { BasisPoints, Cents } from "./money.ts";
import { istDatevSteuerkonto } from "./ust-verrechnung.ts";

/*
 * Kassenbuch als Bericht (#3363): die Zeilen eines Zeitraums mit Anfangsbestand, Summen und Endbestand, für Seite, CSV und PDF.
 * Einnahme und Ausgabe meinen Kasseneinnahmen und Kassenausgaben (§ 146 Abs. 1 Satz 2 AO), also jede Bewegung von Bargeld,
 * auch Einlage, Entnahme und Geldtransit.
 */

/** Im Betrag enthaltene Umsatzsteuer zu einem Satz, Vorzeichen wie der Betrag in der Kasse */
export interface CashBookTax {
  rate: BasisPoints;
  tax: Cents;
}

export interface CashBookReportEntry {
  number: number;
  date: string;
  /** Tag der Erfassung; die Zeile ist seitdem festgeschrieben (GoBD, BMF vom 28.11.2019, Rz. 85: Erfassungsdatum) */
  recordedOn: string;
  /** Art der Zeile (cashEntryLabel) */
  label: string;
  text: string;
  /** Nummer der Rechnung oder des Belegs, leer ohne */
  reference: string;
  /** Eingang positiv, Ausgang negativ */
  amount: Cents;
  /** Bestand nach dieser Zeile */
  balance: Cents;
  taxes: readonly CashBookTax[];
  /** Grund, warum keine Umsatzsteuer enthalten ist, etwa „Kleinunternehmer (§ 19 UStG)“ */
  taxNote: string;
  /** Gegenkonten der Buchung (cashBookContraAccounts) */
  contraAccounts: readonly string[];
  /** Beleg, Rechnung oder Datei liegt in Haben (#3377); null: ohne Aussage (cashBookEvidence) */
  evidence: boolean | null;
  /** Durch eine Gegenzeile aufgehoben */
  reversed: boolean;
  /** Gesellschafter einer Einlage oder Entnahme bei der GbR, leer ohne */
  partner: string;
}

export interface CashBookReport {
  firma: string;
  kontenrahmen: Kontenrahmen;
  zeitraum: Zeitraum;
  /** Tag, an dem der Bericht erstellt ist */
  stand: string;
  opening: Cents;
  closing: Cents;
  entries: readonly CashBookReportEntry[];
}

export interface CashBookTotals {
  income: Cents;
  expense: Cents;
}

/** „19 %“, ein eigener Satz mit Komma: „5,5 %“ */
export const cashBookRateText = (rate: BasisPoints): string => formatRate(rate).replace(".", ",");

/**
 * Ob sich an die Zeile ein Beleg hängen lässt und Haben einen Eigenbeleg dazu erstellt (#3377): Einlage, Entnahme, Abhebung
 * und Einzahlung. Ein Storno bewegt kein Bargeld; an der stornierten Zeile und der Gegenzeile geht es nicht.
 */
export const takesCashFiles = (e: { kind: string; reversesId: string | null; reversed: boolean }): boolean =>
  Object.hasOwn(CASH_BOOKINGS, e.kind) && !e.reversesId && !e.reversed;

/** Ob in Haben ein Beleg liegt; „nein“ nur, wo sich einer anhängen lässt, sonst ohne Aussage (Bareinnahme ohne Rechnung, Übernahme, Storno) */
export const cashBookEvidence = (e: { takesFiles: boolean; hasEvidence: boolean }): boolean | null => e.hasEvidence || (e.takesFiles ? false : null);

/** Summe der Einnahmen und der Ausgaben, beide ohne Vorzeichen; ein Storno zählt auf der Seite seiner Gegenzeile */
export function cashBookTotals(entries: readonly { amount: Cents }[]): CashBookTotals {
  const sum = (sign: 1 | -1) => entries.reduce((total, { amount }) => total + Math.max(sign * amount, 0), 0);
  return { income: sum(1), expense: sum(-1) };
}

/** Summen je Art in der Reihenfolge, in der sie zuerst vorkommt */
export function cashBookTotalsByLabel(entries: readonly { label: string; amount: Cents }[]): (CashBookTotals & { label: string })[] {
  return [...new Set(entries.map((e) => e.label))].map((label) => ({ label, ...cashBookTotals(entries.filter((e) => e.label === label)) }));
}

/**
 * Gegenkonten einer Kassenzeile: die Konten auf der anderen Seite der Buchung, aufsteigend. Steuerkonten fehlen, ihre Beträge
 * stehen als Umsatzsteuer an der Zeile; bucht eine Zeile nur gegen Steuerkonten, sind sie das Gegenkonto. Mit withTax bleiben
 * sie stehen, für Zeilen, an denen Haben keine Umsatzsteuer kennt.
 */
export function cashBookContraAccounts(
  kontenrahmen: Kontenrahmen,
  lines: readonly { account: string; debit: Cents; credit: Cents }[],
  withTax = false,
): string[] {
  const { kasse } = ACCOUNTS[kontenrahmen];
  const balance = (l: { debit: Cents; credit: Cents }) => l.debit - l.credit;
  const cash = lines.filter((l) => l.account === kasse).reduce((sum, l) => sum + balance(l), 0);
  const other = lines.filter((l) => l.account !== kasse && balance(l) * cash < 0).map((l) => l.account);
  const withoutTax = other.filter((account) => withTax || !istDatevSteuerkonto(kontenrahmen, account));
  return [...new Set(withoutTax.length > 0 ? withoutTax : other)].sort();
}
