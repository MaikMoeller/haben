import type { Cents } from "./money.ts";

/*
 * Genaue Brüche für Beträge, die erst in der Summe auf Cent gerundet werden: Privatanteile (beleg-anteile.ts) und
 * Verträge je Monat (vertraege.ts).
 */

/** Das Vorzeichen steht im Zähler, der Nenner ist positiv */
export interface Bruch {
  zaehler: bigint;
  nenner: bigint;
}

/** Kaufmännisch gerundet: halbe Cent vom Null weg */
export const rundeBruch = ({ zaehler, nenner }: Bruch): Cents =>
  Number((zaehler < 0n ? -1n : 1n) * ((2n * (zaehler < 0n ? -zaehler : zaehler) + nenner) / (2n * nenner)));

export const ggt = (a: bigint, b: bigint): bigint => (b === 0n ? a : ggt(b, a % b));

/** Die Summe genauer Brüche, auf einen gemeinsamen Nenner gebracht */
export function summeBruch(brueche: readonly Bruch[]): Bruch {
  const nenner = brueche.reduce((d, b) => (d / ggt(d, b.nenner)) * b.nenner, 1n);
  return { zaehler: brueche.reduce((summe, b) => summe + b.zaehler * (nenner / b.nenner), 0n), nenner };
}
