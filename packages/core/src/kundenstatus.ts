import type { Zeitraum } from "./bwa-zeitraum.ts";
import { addMonthsAnchored } from "./recurring.ts";

/*
 * Status eines Kunden in Auswertungen › Kunden (#3181). Rechnet nur aus den Rechnungsdaten, die der Server liefert:
 * festgeschriebene, am Stichtag nicht stornierte Rechnungen, ohne Stornos und Korrekturen. Genau ein Status je Kunde.
 */

export const KUNDEN_STATUS = ["neu", "aktiv", "wiederkehrend", "eingeschlafen"] as const;
export type KundenStatus = (typeof KUNDEN_STATUS)[number];

export const KUNDEN_STATUS_LABEL: Record<KundenStatus, string> = {
  neu: "Neu",
  aktiv: "Aktiv",
  wiederkehrend: "Wiederkehrend",
  eingeschlafen: "Eingeschlafen",
};

/** Vorgabe der einstellbaren Schwelle */
export const EINGESCHLAFEN_NACH_MONATEN = 3;

/** Regelmäßig heißt: Rechnungen in mindestens so vielen Kalendermonaten der zwölf Monate bis zur letzten Rechnung */
const REGELMAESSIG_AB_MONATEN = 3;

export interface KundenStand {
  status: KundenStatus;
  /** Datum der letzten Rechnung bis zum Stichtag, ohne eine solche der letzten im Zeitraum; null, wenn auch die fehlt */
  letzteRechnung: string | null;
}

/** Am Monatsende gekappt: 30.11. plus 3 Monate ist der 28.02., 29.02. plus 12 Monate der 28.02. */
const plusMonate = (datum: string, monate: number) => addMonthsAnchored(datum, monate, Number(datum.slice(8, 10)));

/** Ende des Zeitraums, im laufenden oder künftigen heute; so bleibt der Status eines vergangenen Zeitraums, wie er war */
export const kundenStichtag = (zeitraum: Zeitraum, heute: string): string => (zeitraum.bis < heute ? zeitraum.bis : heute);

/** Viele Rechnungen in einem Monat machen noch keinen regelmäßigen Kunden, deshalb zählen Monate */
function regelmaessig(tage: readonly string[], letzte: string): boolean {
  const ab = plusMonate(letzte, -12);
  return new Set(tage.filter((tag) => tag > ab).map((tag) => tag.slice(0, 7))).size >= REGELMAESSIG_AB_MONATEN;
}

/**
 * In dieser Reihenfolge: „eingeschlafen“, wer regelmäßig Rechnungen bekam und dessen letzte am Stichtag mehr als `schwelle`
 * Monate her ist; „neu“, wessen erste Rechnung im Zeitraum liegt; „wiederkehrend“, wer regelmäßig Rechnungen bekommt;
 * sonst „aktiv“. Rechnungen nach dem Stichtag zählen nur, wenn es bis dahin keine gibt: Ihr Umsatz steht schon in der
 * Zeile, sie soll dann auch Status und Datum dazu nennen.
 */
export function kundenStatus(rechnungstage: readonly string[], zeitraum: Zeitraum, heute: string, schwelle: number): KundenStand {
  const stichtag = kundenStichtag(zeitraum, heute);
  const bisZumEnde = rechnungstage.filter((tag) => tag <= zeitraum.bis).sort();
  const bisZumStichtag = bisZumEnde.filter((tag) => tag <= stichtag);
  const tage = bisZumStichtag.length > 0 ? bisZumStichtag : bisZumEnde;
  const erste = tage[0];
  const letzte = tage.at(-1);
  if (!erste || !letzte) return { status: "aktiv", letzteRechnung: null };
  const oft = regelmaessig(tage, letzte);
  if (oft && plusMonate(letzte, schwelle) < stichtag) return { status: "eingeschlafen", letzteRechnung: letzte };
  if (erste >= zeitraum.von) return { status: "neu", letzteRechnung: letzte };
  return { status: oft ? "wiederkehrend" : "aktiv", letzteRechnung: letzte };
}
