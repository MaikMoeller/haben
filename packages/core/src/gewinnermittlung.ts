import { isEinzelunternehmen, isKapitalgesellschaft, type Rechtsform } from "./rechtsform.ts";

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

/** Ein Bericht darf keinen Methodenwechsel überdecken; beide Teiljahre sind einzeln auswertbar. */
export function gewinnermittlungImZeitraum(firma: Gewinnermittlungsbeginn, von: string, bis: string): Gewinnermittlungsart | null {
  const anfang = gewinnermittlungImJahr(firma, Number(von.slice(0, 4)));
  return anfang === gewinnermittlungImJahr(firma, Number(bis.slice(0, 4))) ? anfang : null;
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
