import { type BasisPoints, type Cents, taxOf } from "./money.ts";

/*
 * Steuer-Rücklage im Einzelunternehmen (#1629): eigener Prozentsatz vom Gewinn für die Einkommensteuer, abzüglich der
 * gezahlten Vorauszahlungen, dazu die offene Umsatzsteuer. Eine Einkommensteuer rechnet Haben nicht (#2739).
 */

/** Größter Satz, den Haben annimmt: 100 % */
export const RUECKLAGE_SATZ_MAX: BasisPoints = 10_000;

export interface RuecklageEingabe {
  /** Steuerlicher Gewinn des laufenden Jahres bis heute */
  gewinn: Cents;
  satz: BasisPoints;
  /** Für das Jahr gezahlte Einkommensteuer, Soli und Kirchensteuer, Erstattungen abgezogen */
  gezahlt: Cents;
  /** Offene Umsatzsteuer (`offeneZahllast`) */
  umsatzsteuer: Cents;
  /** Stand der Steuer- und Rücklagekonten; null, wenn keines einen bekannten Stand hat */
  vorhanden: Cents | null;
}

export interface Ruecklage {
  /** Anteil vom Gewinn, 0 € bei einem Verlust */
  anteil: Cents;
  /** Davon noch nicht gezahlt; mehr gezahlt als der Anteil mindert die Umsatzsteuer nicht */
  einkommensteuer: Cents;
  bedarf: Cents;
  /** Was auf den Konten fehlt, 0 € heißt gedeckt; null ohne bekannten Kontostand */
  fehlt: Cents | null;
}

export function steuerRuecklage({ gewinn, satz, gezahlt, umsatzsteuer, vorhanden }: RuecklageEingabe): Ruecklage {
  const anteil = taxOf(Math.max(0, gewinn), satz);
  const einkommensteuer = Math.max(0, anteil - gezahlt);
  const bedarf = einkommensteuer + umsatzsteuer;
  return { anteil, einkommensteuer, bedarf, fehlt: vorhanden === null ? null : Math.max(0, bedarf - vorhanden) };
}
