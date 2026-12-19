import { type CentRange, inCentRange, parseEuroSearchRange } from "@haben/core";

/** Ursprüngliche Bruttobeträge stehen in bigint-Spalten, auch für große Zahlenwerte wie Yen. */
export const parseSuchbetrag = (query: string) => parseEuroSearchRange(query, Number.MAX_SAFE_INTEGER);

/** Brutto in Euro und in Belegwährung, wobei ein fehlender Gegenwert null bleibt. */
export interface Suchbetraege {
  suchBruttoEuro: number | null;
  suchBruttoFremd: number | null;
}

export function suchbetragPasst(range: CentRange, betraege: Suchbetraege): boolean {
  return inCentRange(range, betraege.suchBruttoEuro) || inCentRange(range, betraege.suchBruttoFremd);
}
