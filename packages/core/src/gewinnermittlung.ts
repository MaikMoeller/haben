import { isEinzelunternehmen, isKapitalgesellschaft, type Rechtsform } from "./rechtsform.ts";
import { wirtschaftsjahrZu } from "./wirtschaftsjahr.ts";

export type Gewinnermittlungsart = "euer" | "bilanz";

export interface Gewinnermittlungsbeginn {
  rechtsform: Rechtsform;
  bilanzAbJahr?: number | null;
  bilanzEinstieg?: "wechsel" | "direkt" | null;
}

/** Das Jahr des Berichts bzw. der ursprünglichen Buchung zählt, nicht das Datum des heutigen Abrufs (#418). */
export function gewinnermittlungImJahr(firma: Gewinnermittlungsbeginn, jahr: number): Gewinnermittlungsart {
  if (isKapitalgesellschaft(firma.rechtsform)) return "bilanz";
  if (isEinzelunternehmen(firma.rechtsform) && firma.bilanzAbJahr != null && firma.bilanzEinstieg === "direkt") return "bilanz";
  return isEinzelunternehmen(firma.rechtsform) && firma.bilanzAbJahr != null && jahr >= firma.bilanzAbJahr ? "bilanz" : "euer";
}

/**
 * Gewinnermittlung an einem Tag: die seines Jahres der Bücher, also seines Wirtschaftsjahres (#2880); `bilanzAbJahr` ist
 * ebenso ein Wirtschaftsjahr. Den Beginnmonat verlangt die Funktion, damit kein Aufruf ihn vergisst.
 */
export function gewinnermittlungAmTag(firma: Gewinnermittlungsbeginn & { wirtschaftsjahrBeginn: number }, datum: string): Gewinnermittlungsart {
  return gewinnermittlungImJahr(firma, wirtschaftsjahrZu(datum, { beginnMonat: firma.wirtschaftsjahrBeginn }).jahr);
}

/** Ein Bericht darf keinen Methodenwechsel überdecken; beide Teiljahre sind einzeln auswertbar. */
export function gewinnermittlungImZeitraum(
  firma: Gewinnermittlungsbeginn & { wirtschaftsjahrBeginn: number },
  von: string,
  bis: string,
): Gewinnermittlungsart | null {
  const anfang = gewinnermittlungAmTag(firma, von);
  return anfang === gewinnermittlungAmTag(firma, bis) ? anfang : null;
}

/**
 * Voreinstellung ohne Methodenwechsel (#418). Für Buchungen und Berichte gewinnermittlungImJahr verwenden.
 * Privatkonten, Körperschaftsteuer und Ausschüttungen richten sich weiterhin nach der Rechtsform.
 */
export function bilanziert(rechtsform: Rechtsform): boolean {
  return isKapitalgesellschaft(rechtsform);
}

/** Die gebuchte AfA folgt bisher bei GmbH/UG dem Handelsplan; Sonder-AfA und IAB werden steuerlich übergeleitet. */
export function nutztHandelsplan(rechtsform: Rechtsform): boolean {
  return isKapitalgesellschaft(rechtsform);
}
