// Gliederung der Positionen auf dem Blatt (#2084): Überschrift über einer Position, Zwischensumme danach
import { alternativeMain, chosenLines, continuesQuoteBlock, type QuoteLineKind } from "./angebotspositionen.ts";
import { lineGroups } from "./positionsgruppen.ts";
import { listBlocks } from "./reihenfolge.ts";

/** Was eine Position zur Gliederung trägt; ausgeblendete Preise brauchen hier nichts */
export interface LineLayout {
  /** Überschrift über der Position; leer oder fehlend = keine */
  heading?: string;
  /** Zwischensumme nach der Position */
  subtotalAfter?: boolean;
  /** Art im Angebot; die Überschrift einer Alternative beginnt keine Gruppe, sie gehört zu ihrer Hauptposition (2.1a) */
  kind?: QuoteLineKind | null;
}

/** Eine Überschrift beginnt eine Gruppe, die einer Alternative nicht: Die gehört zur Gruppe ihrer Hauptposition (2.1a) */
const startsGroup = (line: LineLayout): boolean => Boolean(line.heading?.trim()) && line.kind !== "alternative";

/** Blöcke der Zwischensummen: Jede beendet ihren Block, gegliedert nummeriert beginnt auch eine Überschrift einen neuen */
const subtotalBlocks = <L extends LineLayout>(lines: readonly L[], grouped: boolean): L[][] =>
  listBlocks(lines.length, (i) => !lines[i - 1]!.subtotalAfter && !(grouped && startsGroup(lines[i]!))).map(({ start, length }) =>
    lines.slice(start, start + length),
  );

/**
 * Zwischensummen: nach jeder Position mit subtotalAfter die Summe ihrer Beträge seit der vorigen Zwischensumme, sonst
 * seit der ersten Position, auch ausgeblendeter. amount nennt den Betrag, wie ihn die Spalte zeigt; counts lässt
 * Positionen aus, die nicht zur Summe gehören (im Angebot optionale und alternative). null, wo keine steht. Gegliedert
 * nummeriert (#2259) beginnt eine Überschrift von vorn: Die Zwischensumme einer Gruppe zählt ab ihrer Überschrift.
 */
export function lineSubtotals<L extends LineLayout>(
  lines: readonly L[],
  amount: (line: L) => number,
  counts: (line: L) => boolean = () => true,
  grouped = false,
): (number | null)[] {
  return subtotalBlocks(lines, grouped).flatMap((block) => {
    const sum = block.reduce((total, line) => (counts(line) ? total + amount(line) : total), 0);
    return block.map((line) => (line.subtotalAfter ? sum : null));
  });
}

/** Paket der E-Rechnung aus Positionen ohne Preis */
export interface PriceBundle {
  /** Indizes der Positionen, aufsteigend */
  lines: number[];
  /** Im selben Block steht ein Paket zu einem anderen Steuersatz; der Name nennt dann den Satz */
  sharesBlock: boolean;
}

/**
 * Pakete der E-Rechnung: Eine Position nach EN 16931 hat eine Steuerkategorie mit Satz, einen Einzelpreis und einen
 * Betrag (BT-151 und BT-152, BT-146, BT-131; Regeln BR-CO-04, BR-26, BR-24) und ist entweder berechnet oder
 * gutgeschrieben; Positionen ohne Preis stehen dort deshalb gebündelt als Pauschale. Ein Paket sind die Positionen, die
 * bundled nennt, mit demselben Steuersatz und derselben Richtung (Einzelpreis negativ = Gutschrift, etwa in einer
 * Rechnungskorrektur) in einem Block: Er endet mit der Position mit Zwischensumme, eine Überschrift beginnt einen neuen,
 * damit jedes Paket unter genau einer steht. Geordnet nach ihrer ersten Position. Steht eine Position allein in ihrem
 * Paket, nennt die E-Rechnung ihren Betrag.
 */
export function priceBundles<L extends LineLayout & { taxRate: number; unitPrice: number }>(lines: readonly L[], bundled: (line: L) => boolean): PriceBundle[] {
  // Je Block: Steuersatz und Richtung → Indizes, in der Reihenfolge der ersten Position
  const blocks: Map<string, { rate: number; lines: number[] }>[] = [new Map()];
  lines.forEach((line, i) => {
    if (line.heading?.trim()) blocks.push(new Map());
    const block = blocks.at(-1)!;
    const key = `${line.taxRate}${line.unitPrice < 0 ? "-" : "+"}`;
    if (bundled(line)) block.set(key, { rate: line.taxRate, lines: [...(block.get(key)?.lines ?? []), i] });
    if (line.subtotalAfter) blocks.push(new Map());
  });
  return blocks.flatMap((block) => {
    const bundles = [...block.values()];
    const severalRates = new Set(bundles.map((bundle) => bundle.rate)).size > 1;
    return bundles.map((bundle) => ({ lines: bundle.lines, sharesBlock: severalRates }));
  });
}

/**
 * Positionen nach einer Auswahl, etwa der des Kunden im Angebot: Eine weggefallene Position gibt ihre Überschrift an die
 * nächste bleibende Position ihres Abschnitts weiter (bis zur nächsten Überschrift) und ihre Zwischensumme an die vorige
 * bleibende Position ihres Blocks (seit der vorigen Zwischensumme). Bleibt dort keine, fällt sie mit weg.
 *
 * Gegliedert nummeriert (#2259) reicht ein Abschnitt von seiner Überschrift bis zu seiner Zwischensumme; fällt er ganz weg,
 * entfallen beide. Folgen danach Positionen der obersten Ebene, steht nur dann eine Zwischensumme davor, wenn sie ohne sie in
 * den noch offenen Abschnitt davor rutschten oder ihre eigene Zwischensumme mitzählte, was vor dem Abschnitt stand. Das gilt
 * auch für `following`, Zeilen, die der Aufrufer danach anhängt; sie stehen nicht im Ergebnis.
 */
export function keepLayout<L extends LineLayout>(
  lines: readonly L[],
  kept: (line: L) => boolean,
  grouped: boolean,
  following: readonly LineLayout[] = [],
): L[] {
  if (!grouped) return keepInBlock(lines, kept);
  const blocks = subtotalBlocks(subtotalToAlternative(lines, kept), true).map((block) => keepInBlock(block, kept));
  const result: L[] = [];
  const [appended = []] = subtotalBlocks(following, true);
  blocks.forEach((remaining, i) => {
    // Angehängte Zeilen setzen den letzten Block fort, wenn ihn keine Zwischensumme und sie keine Überschrift trennt
    const continued = i === blocks.length - 1 && !remaining.at(-1)?.subtotalAfter && !appended[0]?.heading?.trim();
    const next = continued ? [...remaining, ...appended] : remaining;
    if (next.length > 0 && result.length > 0 && needsSubtotalBetween(result, next)) result.push({ ...result.pop()!, subtotalAfter: true });
    result.push(...remaining);
  });
  return result;
}

/** Gegliedert: Rutschte der Block `next` ohne Zwischensumme davor in den offenen Abschnitt, oder zählte seine zu viel? */
function needsSubtotalBetween(before: readonly LineLayout[], next: readonly LineLayout[]): boolean {
  const first = next[0]!;
  if (first.heading?.trim()) return false;
  const lines = [...before, first];
  const kinds = lines.map((line) => line.kind ?? null);
  // Wie groupedQuoteLineNumbers: Nur die Überschrift einer Alternative unter ihrer Hauptposition beginnt keine Gruppe
  const groups = lineGroups(lines.map((line, i) => (continuesQuoteBlock(kinds, i) ? { ...line, heading: "" } : line)));
  // Gleiche Gruppe heißt: kein neuer Abschnitt; null ist die oberste Ebene
  const own = groups.at(-1)!;
  return own === groups.at(-2) && (own !== null || Boolean(next.at(-1)!.subtotalAfter));
}

/**
 * Fällt eine Hauptposition weg und bleibt eine ihrer Alternativen, etwa im Entwurf mit unvollständiger Hauptposition, steht
 * diese für sie: Die Zwischensumme geht an sie, sonst schlösse sie den Abschnitt, ehe die Alternative darin steht.
 */
function subtotalToAlternative<L extends LineLayout>(lines: readonly L[], kept: (line: L) => boolean): L[] {
  const heirs = lines.map((line, i) => {
    if (kept(line) || !line.subtotalAfter) return null;
    const next = lines.findIndex((other, k) => k > i && (other.kind !== "alternative" || kept(other)));
    return lines[next]?.kind === "alternative" ? next : null;
  });
  return lines.map((line, i) => {
    if (heirs[i] !== null) return { ...line, subtotalAfter: false };
    return heirs.includes(i) ? { ...line, subtotalAfter: true } : line;
  });
}

/** keepLayout ohne Rücksicht auf die Nummerierung: über alle Positionen oder in einem gegliederten Abschnitt */
function keepInBlock<L extends LineLayout>(lines: readonly L[], kept: (line: L) => boolean): L[] {
  const result: L[] = [];
  let pendingHeading: string | null = null;
  // Letzte bleibende Position des laufenden Blocks; null nach einer Zwischensumme
  let lastInBlock: number | null = null;
  for (const line of lines) {
    const heading = line.heading?.trim() ?? "";
    // Eine neue Überschrift beginnt einen Abschnitt; eine noch nicht vergebene aus dem alten fällt weg
    if (heading) pendingHeading = null;
    if (kept(line)) {
      result.push(!heading && pendingHeading ? { ...line, heading: pendingHeading } : { ...line });
      pendingHeading = null;
      lastInBlock = line.subtotalAfter ? null : result.length - 1;
      continue;
    }
    if (heading) pendingHeading = heading;
    if (line.subtotalAfter) {
      if (lastInBlock !== null) result[lastInBlock] = { ...result[lastInBlock]!, subtotalAfter: true };
      lastInBlock = null;
    }
  }
  return result;
}

/**
 * Positionen des Auftrags nach der Auswahl des Kunden im Angebot, mit ihrer Gliederung: Eine gewählte Alternative tritt
 * mit Überschrift und Zwischensumme an die Stelle ihrer Hauptposition, deren Textzeile (#1210) entfällt; für die übrigen
 * nicht gewählten Positionen gilt keepLayout. Überall, wo Positionen nach der Auswahl wegfallen (Auftragsbestätigung,
 * Lieferschein, Rechnung). Was danach noch wegfällt (laufende Positionen, Teilmenge), gehört in `kept` statt in einen zweiten
 * Durchgang: Der fände eine Zwischensumme vor, die nur eine jetzt fehlende Position brauchte.
 */
export function chosenWithLayout<L extends LineLayout & { position: number; kind: QuoteLineKind | null }>(
  lines: L[],
  choices: number[],
  grouped: boolean,
  kept: (line: L) => boolean = () => true,
  following: readonly LineLayout[] = [],
): L[] {
  const chosen = new Set(chosenLines(lines, choices).map((line) => line.position));
  // Hauptposition → die gewählte Alternative, die an ihre Stelle tritt
  const replacedBy = new Map<number, number>();
  for (const line of lines) {
    const main = line.kind === "alternative" && chosen.has(line.position) ? alternativeMain(lines, line.position) : null;
    if (main !== null && !chosen.has(main)) replacedBy.set(main, line.position);
  }
  const mainOf = new Map([...replacedBy].map(([main, alternative]) => [alternative, lines.find((line) => line.position === main)!]));
  // Diese Positionen geben ihre Zwischensumme der gewählten Alternative: die Hauptposition, gegliedert auch die Alternativen
  // dazwischen. Sonst schlösse deren Zwischensumme den Abschnitt, ehe die gewählte darin steht
  const handsOver = (line: L, main: number, alternative: number): boolean =>
    line.position === main || (grouped && line.position > main && line.position < alternative);
  const handedOver = lines.map((line) => {
    // Die Überschrift bleibt stehen: An ihr beginnt der Abschnitt, in den die Alternative kommt
    if ([...replacedBy].some(([main, alternative]) => handsOver(line, main, alternative))) return { ...line, subtotalAfter: false };
    const main = mainOf.get(line.position);
    if (!main) return line;
    // Als normale Position: Ihre Überschrift beginnt jetzt einen Abschnitt
    return {
      ...line,
      kind: null,
      heading: line.heading?.trim() ? line.heading : main.heading,
      subtotalAfter: Boolean(line.subtotalAfter) || lines.some((other) => other.subtotalAfter && handsOver(other, main.position, line.position)),
    };
  });
  return keepLayout(handedOver, (line) => chosen.has(line.position) && kept(line), grouped, following);
}
