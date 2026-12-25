import { rundeBruch, summeBruch, type Bruch } from "./bruch.ts";
import { tageBis } from "./fristen.ts";
import type { Cents } from "./money.ts";
import { recurrenceParts } from "./recurrence.ts";

/*
 * Auswertungen › Verträge (#3887): feste Einnahmen aus wiederkehrenden Rechnungen und feste Ausgaben aus Dauerbelegen,
 * auf den Monat umgerechnet. Vierteljährlich zählt zu einem Drittel, jährlich zu einem Zwölftel, wöchentlich 52-mal im
 * Jahr. Gerundet wird erst die Summe.
 */

/** Verträge, die in so vielen Tagen oder früher enden, stehen oben */
export const VERTRAG_ENDET_BALD_TAGE = 90;

/** Betrag je Termin und das Intervall der Vorlage (recurrence.ts) */
export interface Vertragsbetrag {
  betrag: Cents;
  recurrence: string;
}

export interface Vertragswert {
  monat: Cents;
  jahr: Cents;
}

/** Was ein Vertrag im Jahr bringt oder kostet, ungerundet: 52 Wochen oder 12 Monate durch das Intervall */
function jahreswert({ betrag, recurrence }: Vertragsbetrag): Bruch {
  const { weeks, months } = recurrenceParts(recurrence);
  return weeks === null ? { zaehler: BigInt(betrag) * 12n, nenner: BigInt(months) } : { zaehler: BigInt(betrag) * 52n, nenner: BigInt(weeks) };
}

/** Summe der Verträge je Monat und Jahr, jede für sich aus den genauen Werten gerundet; mit einem Vertrag der Wert seiner Zeile */
export function vertragswert(vertraege: readonly Vertragsbetrag[]): Vertragswert {
  const { zaehler, nenner } = summeBruch(vertraege.map(jahreswert));
  return { monat: rundeBruch({ zaehler, nenner: nenner * 12n }), jahr: rundeBruch({ zaehler, nenner }) };
}

export interface Vertragssummen {
  einnahmen: Vertragswert;
  ausgaben: Vertragswert;
  /** Einnahmen minus Ausgaben, aus den gerundeten Summen: So geht die Rechnung auf der Seite auf */
  differenz: Vertragswert;
}

export function vertragssummen(einnahmenListe: readonly Vertragsbetrag[], ausgabenListe: readonly Vertragsbetrag[]): Vertragssummen {
  const einnahmen = vertragswert(einnahmenListe);
  const ausgaben = vertragswert(ausgabenListe);
  return { einnahmen, ausgaben, differenz: { monat: einnahmen.monat - ausgaben.monat, jahr: einnahmen.jahr - ausgaben.jahr } };
}

/** Eine Vorlage mit Ende läuft bis zu ihrem Enddatum, solange davor noch ein Termin kommt; danach zählt sie nicht mehr */
export function vertragLaeuft({ nextDate, endDate }: { nextDate: string; endDate: string | null }, heute: string): boolean {
  return endDate === null || (heute <= endDate && nextDate <= endDate);
}

export function vertragEndetBald(endDate: string | null, heute: string): boolean {
  return endDate !== null && tageBis(endDate, heute) <= VERTRAG_ENDET_BALD_TAGE;
}

/** Reihenfolge der Listen: bald endende zuerst, das nächste Ende voran, dann der größte Betrag je Monat, bei gleichem der Name */
export function ordneVertraege<V extends { name: string; endDate: string | null; monat: Cents }>(vertraege: readonly V[], heute: string): V[] {
  const ende = (v: V) => (vertragEndetBald(v.endDate, heute) ? v.endDate! : "9999-12-31");
  return [...vertraege].sort((a, b) => ende(a).localeCompare(ende(b)) || b.monat - a.monat || a.name.localeCompare(b.name, "de"));
}
