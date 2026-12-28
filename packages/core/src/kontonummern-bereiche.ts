/* Kontonummern als Text aus Nummern und Bereichen, etwa „8301-8309 8334“ (ertragskonten.ts, zins-privatkonten.ts) */

const bereiche = (text: string): [von: number, bis: number][] =>
  text
    .split(" ")
    .map((teil) => teil.split("-").map(Number))
    .map(([von, bis = von]) => [von!, bis!]);

/** Alle Nummern einzeln */
export const nummernAusBereichen = (text: string): string[] =>
  bereiche(text).flatMap(([von, bis]) => Array.from({ length: bis - von + 1 }, (_, i) => String(von + i)));

/** Für die Oberfläche: „8301 bis 8309 und 8334“ */
export function bereicheAlsText(text: string): string {
  const teile = bereiche(text).map(([von, bis]) => (von === bis ? String(von) : `${von} bis ${bis}`));
  return [teile.slice(0, -1).join(", "), teile.at(-1)].filter(Boolean).join(" und ");
}
