import type { BwaZeileDefinition } from "./bwa.ts";
import type { BwaPlanWerte } from "./bwa-plan-vergleich.ts";
import type { BasisPoints, Cents } from "./money.ts";

/*
 * Was die BWA (#1380) zeigt, gemeinsam für die Seite und den Export (#1635): ohne Schalter fehlen Zeilen, die in allen Spalten 0
 * sind, mit „Leere Zeilen anzeigen“ steht jede Zeile der Form, damit die BWA Zeile für Zeile neben die der Steuerberatung
 * passt. Summen und Ergebnis stehen immer.
 */

/** Die Beträge einer Zeile, soweit es für die Ansicht darauf ankommt; ohne Vergleich `null` */
export interface BwaZeileBetraege {
  art: BwaZeileDefinition<string, string>["art"];
  betrag: Cents;
  kumuliert: Cents;
  vergleich: Cents | null;
  vergleichKumuliert: Cents | null;
  /** Nur im Vergleich mit dem Plan (#1611) */
  plan?: BwaPlanWerte;
}

/** Zeile mit Beträgen, die in keiner Spalte etwas hat */
export const bwaZeileLeer = (z: BwaZeileBetraege): boolean =>
  z.art === "zeile" && [z.betrag, z.kumuliert, z.vergleich, z.vergleichKumuliert, z.plan?.offen].every((betrag) => (betrag ?? 0) === 0);

/** Die Zeilen in der Reihenfolge der Form; `alle` zeigt auch leere */
export function sichtbareZeilen<Z extends BwaZeileBetraege>(zeilen: readonly Z[], alle: boolean): Z[] {
  return alle ? [...zeilen] : zeilen.filter((z) => !bwaZeileLeer(z));
}

/** Anteil und Kennzahl: eine Nachkommastelle, ohne Plus; „–“ ohne Wert */
const anteilFormat = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export const bwaAnteilText = (wert: BasisPoints | null): string => (wert === null ? "–" : `${anteilFormat.format(wert / 100)}\u00a0%`);

/** Abweichung in Prozent mit einer Nachkommastelle und Vorzeichen, damit die Spalte bündig steht; „–“ ohne Wert */
const abweichungFormat = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
export const bwaAbweichungText = (wert: BasisPoints | null): string => (wert === null ? "–" : `${abweichungFormat.format(wert / 100)}\u00a0%`);
