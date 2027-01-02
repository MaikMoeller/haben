import type { PlanKostenart, PlanWert } from "./bwa-plan.ts";
import type { TaxRate } from "./invoice.ts";
import type { Cents } from "./money.ts";

/*
 * Gespeicherte Zeilen eines Plans (#1611): je Kostenart und Herkunft eine Zeile mit einem Betrag je Monat. Eine Kostenart
 * setzt sich aus mehreren Herkünften zusammen, etwa Miete aus dem Dauerbeleg und der Rest nach dem Vorjahr.
 */

/** Woher ein Planbetrag kommt; „hand“ ersetzt in seinen Monaten alle anderen */
export const PLAN_HERKUENFTE = ["vorjahr", "dauerbeleg", "wiederkehrend", "afa", "darlehen", "hand"] as const;
export type PlanHerkunft = (typeof PLAN_HERKUENFTE)[number];

export interface PlanZeile {
  kostenart: PlanKostenart;
  herkunft: PlanHerkunft;
  /**
   * Dauerbeleg, Vorlage, Anlage oder Darlehen dahinter; mehrere je Kostenart und Herkunft möglich. Einmaliges aus dem Vorjahr
   * trägt seinen Beleg, seine Anlage oder den Kontakt, der Rest des Vorjahres null. Von Hand immer null.
   */
  herkunftId: string | null;
  bezeichnung: string;
  /** Beträge der Basis vor dem Regler, je Monat; null ohne Basis */
  basis: Cents[] | null;
  /** Je Monat des Wirtschaftsjahres; null nur bei „hand“: Dort gilt die Vorbelegung */
  betraege: (Cents | null)[];
  /** Warum die Zeile nicht zählt, etwa eine einmalige Anschaffung; null = sie zählt */
  ausgenommen: string | null;
  /** Umsatz- bzw. Vorsteuer für die Liquiditätsvorschau (#3933); fehlt oder null: der Satz der Kostenart (planSteuersatz) */
  steuersatz?: TaxRate | null | undefined;
}

/** Die Zeilen, die im Monat mit dem Index `i` gelten: je Kostenart die von Hand, sonst alle übrigen, die zählen */
export function geltendeZeilen(zeilen: readonly PlanZeile[], i: number): { zeile: PlanZeile; betrag: Cents }[] {
  const teile = zeilen.flatMap((zeile) => {
    const betrag = zeile.betraege[i];
    return zeile.ausgenommen === null && betrag != null ? [{ zeile, betrag }] : [];
  });
  const vonHand = new Set(teile.flatMap(({ zeile }) => (zeile.herkunft === "hand" ? [zeile.kostenart] : [])));
  return teile.filter(({ zeile }) => zeile.herkunft === "hand" || !vonHand.has(zeile.kostenart));
}

/** Ein Planbetrag mit den Herkünften, aus denen er besteht */
export interface PlanWertMitHerkunft extends PlanWert {
  herkuenfte: PlanHerkunft[];
}

/** Was je Kostenart und Monat gilt, je mit seiner Planzeile: der Betrag von Hand, sonst die übrigen Herkünfte */
export function planTeile(
  zeilen: readonly PlanZeile[],
  monate: readonly string[],
): { kostenart: PlanKostenart; monat: string; teile: { zeile: PlanZeile; betrag: Cents }[] }[] {
  const jeMonat = monate.map((_, i) => geltendeZeilen(zeilen, i));
  const kostenarten = new Set(zeilen.flatMap((zeile) => (zeile.ausgenommen === null ? [zeile.kostenart] : [])));
  return [...kostenarten].flatMap((kostenart) =>
    monate.flatMap((monat, i) => {
      const teile = jeMonat[i]!.filter((teil) => teil.zeile.kostenart === kostenart);
      return teile.length > 0 ? [{ kostenart, monat, teile }] : [];
    }),
  );
}

/** Der geltende Betrag je Kostenart und Monat: von Hand, sonst die Summe der übrigen Herkünfte */
export function planWerte(zeilen: readonly PlanZeile[], monate: readonly string[]): PlanWertMitHerkunft[] {
  return planTeile(zeilen, monate).map(({ kostenart, monat, teile }) => ({
    kostenart,
    monat,
    betrag: teile.reduce((summe, teil) => summe + teil.betrag, 0),
    herkuenfte: [...new Set(teile.map((teil) => teil.zeile.herkunft))],
  }));
}
