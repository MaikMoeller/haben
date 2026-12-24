import { addDays } from "./holidays.ts";
import { type LiquiditaetsQuelle, type Vorschau, vorschauTage, wirkung, wochentag } from "./liquiditaet.ts";
import type { Cents } from "./money.ts";

/*
 * Momentaufnahme der Liquiditätsvorschau (#2539): was Haben an einem Tag für die nächsten 13 Wochen erwartet hat, damit
 * der Rückblick die Vorschau später mit den Kontoständen vergleicht. Nur Summen, keine Namen und keine Einzelposten.
 */

/** Eine Woche der Aufnahme: Summe je Quelle, Eingänge positiv, Ausgänge negativ; Quellen ohne Posten fehlen */
export interface AufnahmeWoche {
  von: string;
  bis: string;
  quellen: Partial<Record<LiquiditaetsQuelle, Cents>>;
}

export interface Momentaufnahme {
  /** Tag der Aufnahme, zugleich der erste in `tage` */
  datum: string;
  start: Cents;
  /** Erwarteter Tagesendstand je Kalendertag ab `datum`, lückenlos */
  tage: Cents[];
  wochen: AufnahmeWoche[];
}

/** Verdichtet eine Vorschau über 13 Wochen */
export function momentaufnahme(vorschau: Vorschau): Momentaufnahme {
  return {
    datum: vorschau.heute,
    start: vorschau.start,
    tage: vorschauTage(vorschau),
    wochen: vorschau.zeitraeume.map(({ von, bis, posten }) => ({
      von,
      bis,
      quellen: posten.reduce<AufnahmeWoche["quellen"]>((summen, p) => {
        summen[p.quelle.art] = (summen[p.quelle.art] ?? 0) + wirkung(p);
        return summen;
      }, {}),
    })),
  };
}

/** Montag der Woche, in der `datum` liegt (ISO 8601); je Woche gibt es eine Aufnahme */
export const aufnahmeWoche = (datum: string): string => addDays(datum, -((wochentag(datum) + 6) % 7));
