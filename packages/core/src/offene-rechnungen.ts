import { rundeBruch } from "./bruch.ts";
import type { Cents } from "./money.ts";

/*
 * Übersicht offener Rechnungen eines Kunden (#4060): offener Betrag in der Währung der Rechnung und Summen je Währung.
 * Was offen ist, entscheidet wie überall invoiceOpen (lebenszyklus.ts); hier kommt nichts dazu und fällt nichts weg.
 */

export interface OffenerBetrag {
  /** Brutto in der Währung der Rechnung, Vorzeichen wie die Rechnung */
  brutto: Cents;
  /** Dasselbe Brutto in Euro, wie gebucht */
  bruttoEuro: Cents;
  /** Offen in Euro (invoiceOpen) */
  offenEuro: Cents;
}

/**
 * Offener Betrag in der Währung der Rechnung. Haben führt den Rest in Euro zum Kurs der Rechnung; der Kunde schuldet die
 * Fremdwährung, also im selben Verhältnis zurückgerechnet und kaufmännisch gerundet. Ohne Zahlung ist es genau der Betrag
 * der Rechnung, bei einer Rechnung in Euro genau der offene. Nach einer Teilzahlung ist der Rest nur gerechnet: Die Bank bucht
 * zum Tageskurs, wie viel in Fremdwährung ankam, weiß Haben nicht.
 */
export function offenInBelegwaehrung({ brutto, bruttoEuro, offenEuro }: OffenerBetrag): Cents {
  if (offenEuro === bruttoEuro) return brutto;
  if (bruttoEuro === 0) return 0;
  return rundeBruch({ zaehler: BigInt(brutto) * BigInt(offenEuro) * BigInt(Math.sign(bruttoEuro)), nenner: BigInt(Math.abs(bruttoEuro)) });
}

/** Summe je Währung, nie über Währungen hinweg: Euro zuerst, danach nach Kürzel */
export function summenJeWaehrung(zeilen: readonly { waehrung: string; offen: Cents }[]): { waehrung: string; offen: Cents }[] {
  const summen = new Map<string, Cents>();
  for (const { waehrung, offen } of zeilen) summen.set(waehrung, (summen.get(waehrung) ?? 0) + offen);
  return [...summen].map(([waehrung, offen]) => ({ waehrung, offen })).sort((a, b) => waehrungZuerst(a.waehrung, b.waehrung));
}

/** Reihenfolge der Währungen auf der Übersicht: Euro vor allen anderen, die nach Kürzel */
export const waehrungZuerst = (a: string, b: string): number => (a === b ? 0 : a === "EUR" ? -1 : b === "EUR" ? 1 : a.localeCompare(b));
