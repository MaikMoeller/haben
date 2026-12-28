import type { TextLine } from "@haben/core";
import { textColumns } from "@speicherstadt/pdf";
import { mitPdf } from "../../pdf-leser.ts";

/** Eigene Rechnungen sind kurz; Fußzeilen stehen auf jeder Seite, die ersten Seiten genügen */
const MAX_PAGES = 5;
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT = 20 * 1024 * 1024;

export type PdfToText = (pdf: Uint8Array) => Promise<TextLine[] | null>;

export const pdfTextLines: PdfToText = async (pdf) => (await pdfTextMitSeitenzahl(pdf)).zeilen;

/**
 * Spaltenweise wie früher pdftotext: Anschrift und Infoblock können auf gleicher Höhe stehen, und in einer
 * Bezugszeichenzeile steht die Beschriftung über ihrem Wert, nicht neben dem Wert der Nachbarspalte.
 */
export async function pdfTextMitSeitenzahl(pdf: Uint8Array) {
  // Die Seitenzahl bleibt auch ohne lesbare Textebene für den GiroCode nutzbar.
  const ergebnis: { seiten: number; zeilen: TextLine[] | null } = { seiten: 0, zeilen: null };
  try {
    ergebnis.zeilen = await mitPdf(pdf, TIMEOUT_MS, async (reader, source, signal) => {
      ergebnis.seiten = await reader.pageCount(source, { signal });
      const lines: TextLine[] = [];
      // let: Textmenge schon beim Lesen begrenzen.
      let bytes = 0;
      // let: Seiten nacheinander lesen, damit nach einem Abbruch keine weiteren Aufträge warten.
      for (let page = 1; page <= Math.min(ergebnis.seiten, MAX_PAGES); page++) {
        const data = await reader.pageText(source, page, { signal });
        // Ohne vollständige Angaben könnten Gegenhinweise auf den Empfänger fehlen.
        if (data.truncated) return null;
        for (const { words } of textColumns(data).columns.flatMap((column) => column.lines)) {
          const text = words
            .map((word) => word.text)
            .join(" ")
            .trim();
          if (!text) continue;
          bytes += Buffer.byteLength(text);
          if (bytes > MAX_OUTPUT) return null;
          const left = Math.min(...words.map((word) => word.x)) / data.width;
          const top = Math.min(...words.map((word) => word.y)) / data.height;
          lines.push({ page, text, left, top });
        }
      }
      return lines.length > 0 ? lines : null;
    });
  } catch {
    // Die Erkennung ist optional. Auch bei einem Lesefehler bleibt der Upload möglich.
  }
  return ergebnis;
}
