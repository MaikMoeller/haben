import { alternativeInsertIndex, type ListBlock, moveBlock, type QuoteLineKind } from "@haben/core";
import { MAX_AUSGANGSPOSITIONEN } from "./invoice.ts";

/*
 * Zeilen des Positionseditors (#2259). Gespeichert hängt die Überschrift an der ersten Position ihrer Gruppe und die
 * Zwischensumme an der letzten (#2084); im Editor sind beide eigene Zeilen. So bleibt eine Überschrift stehen, wenn eine
 * Position wandert, und die Zwischensumme bleibt das Ende ihrer Gruppe: Eine Position davor gehört zur Gruppe, eine
 * dahinter steht wieder oben. Wer die Überschrift verschiebt, verschiebt die ganze Gruppe.
 */

/** Was eine Position zur Gliederung trägt, wie im Eingabestand: null = keine Überschrift, "" = Feld offen und leer */
export interface GliederungsStand {
  heading: string | null;
  subtotalAfter: boolean;
  /** Art im Angebot: Die Überschrift einer Alternative beginnt keine Gruppe (wie lineSubtotals und die Nummer 2.1a) */
  kind?: string | null;
}

/** Eine Zeile des Editors; `line` ist der Index der Position, an der Überschrift oder Zwischensumme hängt */
export interface Zeile {
  art: "ueberschrift" | "position" | "zwischensumme";
  line: number;
  /** Überschrift ohne Text oder an einer Alternative: Feld offen, aber keine Gruppe, wie auf dem Blatt */
  leer?: boolean;
}

type DuplizierbarePosition = GliederungsStand & { key: number; kind?: QuoteLineKind | null };

export function positionDuplizieren<L extends DuplizierbarePosition>(lines: L[], key: number, neuerKey: number): L[] {
  if (lines.length >= MAX_AUSGANGSPOSITIONEN) return lines;
  const index = lines.findIndex((line) => line.key === key);
  const original = lines[index];
  if (!original) return lines;
  const ende =
    original.kind === null
      ? alternativeInsertIndex(
          lines.map((line) => line.kind ?? null),
          index,
        )
      : index + 1;
  const kopie = { ...original, key: neuerKey, heading: null, subtotalAfter: false };
  // Liegt die Zwischensumme mitten im Alternativblock, bleibt die Kopie davor und der originale Block zusammen.
  if (lines.slice(index, ende - 1).some((line) => line.subtotalAfter)) {
    return [...lines.slice(0, index), { ...kopie, heading: original.heading }, { ...original, heading: null }, ...lines.slice(index + 1)];
  }
  const letzte = lines[ende - 1]!;
  if (!letzte.subtotalAfter) return [...lines.slice(0, ende), kopie, ...lines.slice(ende)];
  return [...lines.slice(0, ende - 1), { ...letzte, subtotalAfter: false }, { ...kopie, subtotalAfter: true }, ...lines.slice(ende)];
}

export function zeilenAus(lines: readonly GliederungsStand[]): Zeile[] {
  return lines.flatMap((line, i): Zeile[] => [
    ...(line.heading !== null
      ? [{ art: "ueberschrift" as const, line: i, ...(line.heading.trim() && line.kind !== "alternative" ? {} : { leer: true }) }]
      : []),
    { art: "position", line: i },
    ...(line.subtotalAfter ? [{ art: "zwischensumme" as const, line: i }] : []),
  ]);
}

/**
 * Positionen in der Reihenfolge der Zeilen: Eine Überschrift geht an die nächste Position, eine Zwischensumme an die
 * vorige. null, wenn eine Überschrift ohne Position bliebe oder eine Zwischensumme keine Position davor hätte.
 */
export function linesAusZeilen<L extends GliederungsStand>(lines: readonly L[], zeilen: readonly Zeile[]): L[] | null {
  const result: L[] = [];
  let ueberschrift: string | null = null;
  // Eine Überschrift wartet auf ihre erste Position
  let offen = false;
  for (const zeile of zeilen) {
    if (zeile.art === "ueberschrift") {
      if (offen) return null;
      ueberschrift = lines[zeile.line]!.heading;
      offen = true;
    } else if (zeile.art === "position") {
      result.push({ ...lines[zeile.line]!, heading: offen ? ueberschrift : null, subtotalAfter: false });
      offen = false;
    } else {
      const vorige = result.at(-1);
      if (offen || !vorige || vorige.subtotalAfter) return null;
      result[result.length - 1] = { ...vorige, subtotalAfter: true };
    }
  }
  return offen ? null : result;
}

/**
 * Gehört Zeile i zum Block davor (useSortableList)? Eine Position, wenn `fortsetzung` es für sie sagt (im Angebot eine
 * Alternative zu ihrer Hauptposition), auch über die Zwischensumme der Hauptposition hinweg; die Zwischensumme dann mit.
 * Über eine Überschrift hinweg nie.
 */
export function setztBlockFort(zeilen: readonly Zeile[], i: number, fortsetzung: (line: number) => boolean): boolean {
  const zeile = zeilen[i]!;
  const davor = zeilen[i - 1]?.art;
  if (zeile.art === "zwischensumme") return davor === "position" && zeilen[i + 1]?.art === "position" && fortsetzung(zeilen[i + 1]!.line);
  return zeile.art === "position" && (davor === "position" || davor === "zwischensumme") && fortsetzung(zeile.line);
}

/**
 * Einheiten der obersten Ebene: je Gruppe eine, von der Überschrift bis zur Zwischensumme oder vor die nächste
 * Überschrift, sonst je Block eine. `einheitVon[i]` ist die Einheit, zu der Block i gehört.
 */
export function einheitenAus(zeilen: readonly Zeile[], blocks: readonly ListBlock[]): { einheiten: ListBlock[]; einheitVon: number[] } {
  const einheiten: ListBlock[] = [];
  const einheitVon: number[] = [];
  let gruppeOffen = false;
  for (const block of blocks) {
    const erste = zeilen[block.start]!;
    const beginntGruppe = erste.art === "ueberschrift" && !erste.leer;
    if (beginntGruppe || !gruppeOffen) einheiten.push({ start: block.start, length: 0 });
    einheiten.at(-1)!.length += block.length;
    einheitVon.push(einheiten.length - 1);
    if (beginntGruppe) gruppeOffen = true;
    // Die Zwischensumme schließt die Gruppe, auch mitten in einem Block (Hauptposition, Zwischensumme, Alternative)
    if (zeilen.slice(block.start, block.start + block.length).some((z) => z.art === "zwischensumme")) gruppeOffen = false;
  }
  return { einheiten, einheitVon };
}

/**
 * Wo Block i in seiner Gruppe steht, für den Rahmen um die Gruppe (#2343); null außerhalb einer Gruppe. „ganz“: Der Block
 * ist die ganze Gruppe, so beim Ziehen an einer Überschrift (useSortableList, einheiten).
 */
export type GruppenLage = "anfang" | "mitte" | "ende" | "ganz" | null;

export function gruppenLagen(zeilen: readonly Zeile[], blocks: readonly ListBlock[]): GruppenLage[] {
  const { einheiten, einheitVon } = einheitenAus(zeilen, blocks);
  return blocks.map((block, i) => {
    const einheit = einheiten[einheitVon[i]!]!;
    const erste = zeilen[einheit.start]!;
    if (erste.art !== "ueberschrift" || erste.leer) return null;
    const amEnde = block.start + block.length === einheit.start + einheit.length;
    if (block.start === einheit.start) return amEnde ? "ganz" : "anfang";
    return amEnde ? "ende" : "mitte";
  });
}

/**
 * Block `from` an die Stelle von Block `to` (Blöcke wie in useSortableList). Eine Überschrift nimmt ihre Gruppe mit
 * (einheitenAus) und landet nie mitten in einer anderen Gruppe; eine Zwischensumme bleibt stehen. Ob das Ergebnis eine
 * gültige Gliederung ist, sagt linesAusZeilen.
 */
export function verschiebeZeilen(zeilen: Zeile[], blocks: ListBlock[], from: number, to: number): Zeile[] {
  const art = zeilen[blocks[from]?.start ?? -1]?.art;
  if (art === "zwischensumme") return zeilen;
  if (art === "position") return moveBlock(zeilen, blocks, from, to);
  const { einheiten, einheitVon } = einheitenAus(zeilen, blocks);
  const von = einheitVon[from]!;
  // „Nach unten“ zielt auf den nächsten Block, bei einer Gruppe ihre eigene erste Position: gemeint ist die Einheit danach
  const nach = einheitVon[to]! === von && to > from ? von + 1 : einheitVon[to]!;
  return nach < einheiten.length ? moveBlock(zeilen, einheiten, von, nach) : zeilen;
}
