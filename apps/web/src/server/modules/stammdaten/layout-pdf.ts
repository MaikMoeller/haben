import { isPdfError, type Line, type PageText, type PdfReader, type PdfSource, readingBlocks, type TextColumn, textColumns } from "@speicherstadt/pdf";
import { mitPdf } from "../../pdf-leser.ts";

const MAX_BYTES = 16 * 1024 * 1024;
/** Spielraum über dem größten Zeilenabstand einer Spalte, ab dem eine Zeile darunter nicht mehr zu ihr gehört */
const ANSCHLUSS = 1.25;

/** Lage einer Zeile quer zur Schreibrichtung */
const quer = ({ rotation, words }: Line) => (rotation % 180 === 0 ? words[0]!.y : words[0]!.x);

/** Abstände aufeinanderfolgender Zeilen quer zur Schreibrichtung */
const abstaende = (zeilen: Line[]) => zeilen.slice(1).map((line, i) => Math.abs(quer(line) - quer(zeilen[i]!)));

/**
 * Folgt die Zeile im Zeilenabstand der Zeilen darüber? Bei nur einer Zeile darüber gilt deren Höhe oder, wenn größer,
 * der kleinste Zeilenabstand der Spalte, höchstens aber das ANSCHLUSS-Fache der Höhe. So bleibt eine gleichmäßig weit
 * gesetzte Spalte zusammen.
 */
function schliesstAn(zeilen: Line[], zeile: Line, kleinsterAbstand: number): boolean {
  const letzte = zeilen.at(-1)!;
  const bisher = abstaende(zeilen);
  const hoehe = Math.max(...letzte.words.map(({ width, height }) => (letzte.rotation % 180 === 0 ? height : width)));
  const mass = bisher.length > 0 ? Math.max(...bisher) : Math.max(hoehe, Math.min(kleinsterAbstand, ANSCHLUSS * hoehe));
  return Math.abs(quer(zeile) - quer(letzte)) <= ANSCHLUSS * mass;
}

/**
 * Teilt eine Spalte, wo eine Zeile mit Absatzabstand folgt. Eine eigene Zeile wie „Hamburg, den 02.10.2026“ unter der
 * Anschrift ergänzt so keinen fehlenden Ort, auch wenn der Leser sie der Spalte zuordnet. Den kleinsten Abstand zählt
 * erst ab drei Zeilen: Bei zwei wäre er der Abstand zur fraglichen Zeile selbst.
 * Grenze: Steht die Anschrift weit (Durchschuss, row-gutter) und die Zeile darunter kaum weiter, ist sie von einer
 * gleichmäßig weit gesetzten Anschrift nicht zu unterscheiden und gehört zur Spalte.
 */
function absaetze(lines: Line[]): Line[][] {
  const alle = abstaende(lines);
  const kleinsterAbstand = alle.length > 1 ? Math.min(...alle) : 0;
  const teile: Line[][] = [];
  for (const line of lines) {
    const teil = teile.at(-1);
    if (teil && schliesstAn(teil, line, kleinsterAbstand)) teil.push(line);
    else teile.push([line]);
  }
  return teile;
}

/** Ergänzt die PDF-Reihenfolge für Anschriften, die innerhalb einer Spalte umbrechen. */
function lesereihenfolgen(seite: PageText): string {
  const text = ({ words }: Line) => words.map((wort) => wort.text).join(" ");
  const inhalt = seite.lines.map(text).join("\n");
  const varianten = new Set([inhalt]);
  const ergaenze = ({ lines }: TextColumn) => {
    for (const teil of absaetze(lines)) if (teil.length > 1) varianten.add(teil.map(text).join("\n"));
  };
  const { blocks } = readingBlocks(seite);
  for (const [i, { columns, continuedColumn, rows }] of blocks.entries()) {
    columns.forEach(ergaenze);
    if (continuedColumn) {
      ergaenze(continuedColumn);
      continue;
    }
    // Vor einer einzelnen Position oder einer kleiner gesetzten Tabelle bestätigt der Leser das neue Spaltenraster nicht
    // immer. Die Zeile dazwischen zählt dann als mögliches Ende einer Spalte darüber, wenn sie im Zeilenabstand folgt.
    const ende = blocks[i + 1];
    const tabelle = blocks[i + 2];
    if (columns.length > 1 && ende?.rows.length === 1 && ende.columns.length === 1 && tabelle && tabelle.columns.length > 1) {
      const lines = [...rows, ...ende.rows].flatMap(({ cells }) => cells.map(({ line }) => line));
      textColumns({ ...seite, lines }).columns.forEach(ergaenze);
    }
  }
  // fehlendeAngaben entfernt Leerraum. Das Trennzeichen verhindert Treffer über zwei Varianten hinweg.
  return [...varianten].join("\u001e");
}

async function lesen(leser: PdfReader, quelle: PdfSource, signal: AbortSignal): Promise<string[]> {
  const pages = await leser.pageCount(quelle, { signal });
  const seiten: string[] = [];
  // let: Größe schon beim Lesen begrenzen.
  let bytes = 0;
  while (seiten.length < pages) {
    const seite = await leser.pageText(quelle, seiten.length + 1, { signal, includeDiagonal: true });
    if (seite.truncated || !seite.diagonalLines) throw new Error("Unvollständige Textebene");
    const text = [lesereihenfolgen(seite), ...seite.diagonalLines].join("\n");
    bytes += Buffer.byteLength(text);
    if (bytes > MAX_BYTES) throw new Error("Textebene zu groß");
    seiten.push(text);
  }
  return seiten;
}

/** Ein PdfError timeout ist danach die Frist samt Warten auf den Leser, nicht das Layout. */
export function layoutSeiten(pdf: Uint8Array): Promise<string[]> {
  return mitPdf(pdf, 30_000, (leser, quelle, signal) =>
    lesen(leser, quelle, signal).catch((error: unknown) => {
      // Hier ist timeout die Zeitgrenze des Lesers je Auftrag: Sie zählt kein Warten und liegt am Layout. Die Frist von
      // mitPdf kommt hier als aborted an.
      if (isPdfError(error) && error.code === "timeout") throw new Error("Zeitgrenze des Lesers");
      throw error;
    }),
  );
}
