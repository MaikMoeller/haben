import type { PageText, Word } from "@speicherstadt/pdf/text-layer";

/*
 * Wörter einer Belegseite für die Tastatur (#2289): Zeilen, wie man sie sieht. Die Textebene liefert bei Spalten erst die
 * ganze linke; von „Rechnungsnummer“ soll Pfeil rechts aber zur Nummer daneben führen, nicht zur Beschriftung darunter.
 */

export type Wortzeilen = readonly (readonly Word[])[];

/** Ein Wort nach Zeile und Platz darin, beide ab 0 */
export interface Wortort {
  zeile: number;
  wort: number;
}

const PFEILE = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;
export type Pfeil = (typeof PFEILE)[number];

export const istPfeil = (taste: string): taste is Pfeil => (PFEILE as readonly string[]).includes(taste);

/** Ob der Pfeil im Text nach vorn führt, zur nächsten Zeile oder Seite */
export const vorwaerts = (taste: Pfeil) => taste === "ArrowRight" || taste === "ArrowDown";

const mitteY = (wort: Word) => wort.y + wort.height / 2;

/** Ob beide auf einer Höhe stehen, mit derselben Schwelle wie die Textebene (`sameRow`): Ein hohes Logo fasst die Zeilen daneben nicht zusammen */
const aufEinerHoehe = (a: Word, b: Word) => Math.abs(mitteY(a) - mitteY(b)) <= Math.min(a.height, b.height) / 2;

/** Die Zeilen einer Seite von oben nach unten, je von links nach rechts; gedrehter Text (am Rand) bleibt für sich, am Ende */
export function wortzeilen(text: PageText): Wortzeilen {
  const gedreht = text.lines.filter((zeile) => zeile.rotation !== 0).map((zeile) => zeile.words);
  const woerter = text.lines.filter((zeile) => zeile.rotation === 0).flatMap((zeile) => zeile.words);
  const zeilen: Word[][] = [];
  for (const wort of woerter.toSorted((a, b) => mitteY(a) - mitteY(b))) {
    const letzte = zeilen.at(-1);
    // Verglichen wird mit dem ersten Wort der Zeile, sonst summieren sich kleine Abstände zu einer Zeile aus mehreren
    if (letzte && aufEinerHoehe(letzte[0]!, wort)) letzte.push(wort);
    else zeilen.push([wort]);
  }
  return [...zeilen.map((zeile) => zeile.toSorted((a, b) => a.x - b.x)), ...gedreht].filter((zeile) => zeile.length > 0);
}

/** Lücke zwischen beiden in der Breite, 0 übereinander */
const luecke = (a: Word, b: Word) => Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));

/**
 * Wo man in einer Zeile ankommt: mit links und rechts am Ende oder Anfang, mit hoch und runter beim nächsten Wort. Stehen
 * mehrere darüber oder darunter, zählt der linke Rand: So bleibt man in der Spalte, wenn die Wörter verschieden lang sind
 */
function inZeile(zeile: readonly Word[], taste: Pfeil, von: Word): number {
  if (taste === "ArrowRight") return 0;
  if (taste === "ArrowLeft") return zeile.length - 1;
  const naeher = (a: Word, b: Word) => luecke(a, von) - luecke(b, von) || Math.abs(a.x - von.x) - Math.abs(b.x - von.x);
  return zeile.reduce((bestes, wort, nr) => (naeher(wort, zeile[bestes]!) < 0 ? nr : bestes), 0);
}

/** Das Wort, zu dem ein Pfeil führt; null am Rand der Seite */
export function naechsterOrt(zeilen: Wortzeilen, ort: Wortort, taste: Pfeil): Wortort | null {
  const zeile = zeilen[ort.zeile]!;
  const daneben = ort.wort + (vorwaerts(taste) ? 1 : -1);
  if ((taste === "ArrowLeft" || taste === "ArrowRight") && zeile[daneben]) return { zeile: ort.zeile, wort: daneben };
  const nr = ort.zeile + (vorwaerts(taste) ? 1 : -1);
  const ziel = zeilen[nr];
  return ziel ? { zeile: nr, wort: inZeile(ziel, taste, zeile[ort.wort]!) } : null;
}

/** Wo man auf der nächsten oder vorigen Seite ankommt, wenn der Pfeil von `von` aus über den Rand führt; `zeilen` ist nicht leer */
export function betrete(zeilen: Wortzeilen, taste: Pfeil, von: Word): Wortort {
  const nr = vorwaerts(taste) ? 0 : zeilen.length - 1;
  return { zeile: nr, wort: inZeile(zeilen[nr]!, taste, von) };
}

/** Der Viewer und die Wörter für die Tastatur teilen sich je Seite eine Anfrage */
export function jedeSeiteEinmal<T>(lesen: (seite: number) => Promise<T>): (seite: number) => Promise<T> {
  const gelesen = new Map<number, Promise<T>>();
  return (seite) => {
    const text = gelesen.get(seite) ?? lesen(seite);
    gelesen.set(seite, text);
    return text;
  };
}
