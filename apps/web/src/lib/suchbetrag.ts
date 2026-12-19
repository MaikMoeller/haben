import { type CentRange, inCentRange } from "@haben/core";

/** Brutto in Euro und in Belegwährung, wobei ein fehlender Gegenwert null bleibt. */
export interface Suchbetraege {
  suchBruttoEuro: number | null;
  suchBruttoFremd: number | null;
}

export function suchbetragPasst(range: CentRange, betraege: Suchbetraege): boolean {
  return inCentRange(range, betraege.suchBruttoEuro) || inCentRange(range, betraege.suchBruttoFremd);
}
