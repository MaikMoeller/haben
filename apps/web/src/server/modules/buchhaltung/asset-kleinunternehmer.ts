import { db, type Db, type Tx } from "../../db/index.ts";
import { today } from "../../today.ts";
import { kleinunternehmerHistory, lastDayOfMonth } from "../stammdaten/index.ts";

/** Kleinunternehmer je Monat (Stand am Monatsende, wie die Voranmeldung) */
export type KleinunternehmerInMonth = (month: number) => boolean;

export async function kleinunternehmerInYear(year: number, q: Db | Tx = db): Promise<KleinunternehmerInMonth> {
  return (await kleinunternehmerByYear(q))(year);
}

/** Kleinunternehmer je Jahr und Monat, aus einem Verlauf für mehrere Jahre (frühere Jahre beim Buchen, #530) */
export async function kleinunternehmerByYear(q: Db | Tx = db): Promise<(year: number) => KleinunternehmerInMonth> {
  const history = await kleinunternehmerHistory(q);
  return (year) => (month) => history(lastDayOfMonth(year, month));
}

/**
 * Kleinunternehmer im letzten Monat mit Privatnutzung bis heute, also im laufenden Monat oder im Monat eines früheren Abgangs
 * (privateUseMonths): Die Seite einer Anlage nennt die Privatnutzung dann ohne Umsatzsteuer wie privateUseForYear
 */
export async function kleinunternehmerLastUseMonth(disposalDate: string | null): Promise<boolean> {
  const day = disposalDate !== null && disposalDate < today() ? disposalDate : today();
  const [year, month] = day.split("-").map(Number) as [number, number];
  return (await kleinunternehmerInYear(year))(month);
}
