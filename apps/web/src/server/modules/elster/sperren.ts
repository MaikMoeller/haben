import { lstaKey, periodKey, type LstaZeitraum, type VatPeriod } from "@haben/core";

/**
 * Schlüssel der Sendesperre je Abgabe. Senden, Vermerken und Klären derselben Abgabe laufen unter demselben Schlüssel nie
 * gleichzeitig; eine unklare Übermittlung sperrt genau ihn (unklar.ts).
 */
export const SPERRE = {
  ustva: (id: string) => `haben.ustva.${id}`,
  dauerfrist: (jahr: number) => `haben.dauerfrist.${jahr}`,
  zm: (zeitraum: VatPeriod) => `haben.zm.${periodKey(zeitraum)}`,
  jahreserklaerung: (form: string, jahr: number) => `haben.jahreserklaerung.${form}.${jahr}`,
  lsta: (zeitraum: LstaZeitraum) => `haben.lsta.${lstaKey(zeitraum)}`,
  lstb: (mitarbeiterId: string, jahr: number) => `haben.lstb.${mitarbeiterId}.${jahr}`,
  kapest: (id: string) => `haben.kapest.${id}`,
  /** Je Thema, nicht je Text: Eine unklare Nachricht sperrte sonst nur genau denselben Wortlaut */
  nachricht: (thema: string) => `haben.nachricht.${thema}`,
} as const;
