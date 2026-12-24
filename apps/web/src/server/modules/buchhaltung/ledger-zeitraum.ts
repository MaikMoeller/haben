import { addDays, monthIndex, monthOfDate, monthOfIndex, periodRange, wirtschaftsjahr, type WirtschaftsjahrEinstellung } from "@haben/core";
import { z } from "zod";
import { type Db, db, type Tx } from "../../db/index.ts";
import { type Company, loadCompany, wirtschaftsjahrDerFirma, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";

/* Zeiträume von Saldenliste und Kontenblatt: das Wirtschaftsjahr, ein Quartal oder ein Monat darin (#2880) */

/** Zeitraum mit Beginn (einschließlich) und Ende (ausschließlich), beide JJJJ-MM-TT, innerhalb eines Jahres */
export interface LedgerRange {
  from: string;
  to: string;
}

/** Wirtschaftsjahr `year` (Kalenderjahr seines Endes) mit ausschließlichem Ende */
export function wirtschaftsjahrRange(einstellung: WirtschaftsjahrEinstellung, year: number): LedgerRange {
  const wj = wirtschaftsjahr(year, einstellung);
  if (!wj) throw new RangeError(`Im Jahr ${year} endet kein Wirtschaftsjahr der Firma.`);
  return { from: wj.von, to: addDays(wj.bis, 1) };
}

/**
 * Erster Tag der Bilanz im Einzelunternehmen, sonst null. Salden über mehrere Jahre zählen erst ab hier: Für die Zeit davor
 * gilt allein die geprüfte Eröffnung (H 4.6 EStH, „Bewertung von Wirtschaftsgütern“;
 * docs/einzelunternehmen-bilanz.md, „Kapital und Saldenvortrag“).
 */
export function bilanzBeginn(company: Company): string | null {
  return company.bilanzAbJahr === null ? null : wirtschaftsjahrDerFirma(company, company.bilanzAbJahr).von;
}

/** Zeitraum als Text: das ganze Jahr, ein Quartal (q1–q4) oder ein Monat (m1–m12) */
export const ledgerPeriodSchema = z
  .string()
  .regex(/^(jahr|q[1-4]|m([1-9]|1[0-2]))$/)
  .default("jahr");

/** Erster Tag des Monats, der `monate` Monate nach dem Monat von `datum` liegt */
const monatsbeginn = (datum: string, monate: number) => periodRange(monthOfIndex(monthIndex(monthOfDate(datum)) + monate)).start;

/** Wie ledgerRange, mit dem Wirtschaftsjahr aus den Firmendaten */
export async function ledgerRangeDerFirma(year: number, period?: string, q: Db | Tx = db): Promise<LedgerRange> {
  return ledgerRange(wirtschaftsjahrEinstellung(await loadCompany(q)), year, period);
}

/**
 * Zeitraum aus dem Jahr des Wirtschaftsjahres und optional Monat (m1–m12, der Kalendermonat in dem Kalenderjahr, in dem
 * er zum Wirtschaftsjahr gehört) oder Quartal (q1–q4, je drei Monate ab Beginn des Wirtschaftsjahres)
 */
export function ledgerRange(einstellung: WirtschaftsjahrEinstellung, year: number, period?: string): LedgerRange {
  const jahr = wirtschaftsjahrRange(einstellung, year);
  const month = /^m(\d{1,2})$/.exec(period ?? "");
  const quarter = /^q([1-4])$/.exec(period ?? "");
  if (month && Number(month[1]) >= 1 && Number(month[1]) <= 12) {
    const versatz = (Number(month[1]) - Number(jahr.from.slice(5, 7)) + 12) % 12;
    return { from: monatsbeginn(jahr.from, versatz), to: monatsbeginn(jahr.from, versatz + 1) };
  }
  if (quarter) {
    const q = Number(quarter[1]);
    return { from: monatsbeginn(jahr.from, (q - 1) * 3), to: monatsbeginn(jahr.from, q * 3) };
  }
  return jahr;
}
