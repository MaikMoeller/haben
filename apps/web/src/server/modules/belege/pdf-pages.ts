import { isPdfError } from "@speicherstadt/pdf";
import { ExtractionError } from "./extraction-schema.ts";
import { mitPdf } from "../../pdf-leser.ts";

/** Längere Seite in Pixeln: A4 wird rund 1130 × 1600, genug für Kassenzettel und Kleingedrucktes */
const SCALE_TO = 1600;
const TIMEOUT_MS = 60_000;

export interface PageImages {
  /** PNG je Seite, in Seitenfolge */
  pages: Uint8Array[];
  /** Das PDF hat mehr Seiten als umgewandelt wurden */
  truncated: boolean;
}

/** `scaleTo`: längere Seite in Pixeln, ohne Angabe die Größe für die Auslesung */
export type PdfToImages = (pdf: Uint8Array, maxPages: number, scaleTo?: number) => Promise<PageImages>;

export const pdfToPageImages: PdfToImages = async (pdf, maxPages, scaleTo = SCALE_TO) => {
  try {
    return await mitPdf(pdf, TIMEOUT_MS, async (leser, quelle, signal) => {
      const pages = await leser.pageCount(quelle, { signal });
      const bilder: Uint8Array[] = [];
      // Nacheinander, damit ein langer Beleg den Leser nicht mit Aufträgen für alle Seiten belegt.
      while (bilder.length < Math.min(pages, maxPages)) {
        const bild = await leser.pageImage(quelle, bilder.length + 1, { longestEdge: scaleTo, format: "png", signal });
        bilder.push(bild.bytes);
      }
      return { pages: bilder, truncated: pages > maxPages };
    });
  } catch (error) {
    // Meldungen des Lesers können Beleginhalt enthalten.
    if (isPdfError(error) && error.code === "timeout") {
      throw new ExtractionError("Das PDF ließ sich nicht rechtzeitig in Bilder umwandeln.", "pdf-zeitueberschreitung");
    }
    if (isPdfError(error) && error.code === "busy") {
      throw new ExtractionError("Der PDF-Leser ist gerade ausgelastet. Bitte später erneut auslesen.", "pdf-ausgelastet");
    }
    throw new ExtractionError("Das PDF ließ sich nicht in Bilder umwandeln. Ist es beschädigt oder mit einem Passwort geschützt?", "pdf-unlesbar");
  }
};
