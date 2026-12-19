import { sha256Of } from "@speicherstadt/gobd-kern/dateispeicher";
import { createPdfReader, isPdfError, PdfError, type PdfReader, type PdfSource } from "@speicherstadt/pdf";
import { SEITEN_HOECHSTENS } from "../lib/belegseiten.ts";
import { env } from "./env.ts";

/** Mehr Wörter hat keine Belegseite; darüber fehlt der Rest in der Textebene */
const WOERTER_HOECHSTENS = 5000;

/** Auch bei großen PDF-Seiten bleibt der Speicherbedarf eines Bilds begrenzt. */
const MAX_PDF_PIXEL = 16_000_000;

// Nitro-Plugins und SSR-Bundle laden getrennte Modulkopien. Beide müssen denselben Prozess beenden können.
const LESER = Symbol.for("haben.pdf-leser");
const prozessweit = globalThis as { [LESER]?: { leser: PdfReader; ende: AbortController } };

/** Der gebaute Server nennt den Einstieg des Prozesses in PDF_WORKER_PATH, im Entwicklungsserver startet der Baustein seinen eigenen. */
export function pdfLeser() {
  const vorhanden = prozessweit[LESER];
  if (vorhanden) return vorhanden;
  const einstieg = env().PDF_WORKER_PATH;
  const leser = createPdfReader({
    maxPixels: MAX_PDF_PIXEL,
    maxPages: SEITEN_HOECHSTENS,
    maxWords: WOERTER_HOECHSTENS,
    ...(einstieg ? { workerCommand: [process.execPath, einstieg] } : {}),
  });
  prozessweit[LESER] = { leser, ende: new AbortController() };
  return prozessweit[LESER];
}

/**
 * Beendet den Prozess, der PDFs liest, und lehnt ab, was noch wartet, damit der Server sich beenden kann: Jeder
 * laufende und wartende Auftrag hielte ihn sonst am Leben, bis zur Zeitgrenze des Lesers je Auftrag.
 */
export function schliessePdfLeser(): void {
  // Ein einzelner Abbruch würde den nächsten Dateiabruf starten. Deshalb zuerst die Warteschlange leeren.
  prozessweit[LESER]?.leser.close();
  prozessweit[LESER]?.ende.abort();
  delete prozessweit[LESER];
}

/** Bild und Text eines Belegs nutzen denselben Schlüssel. Das Zeitlimit zählt auch beim Warten auf den Leser. */
export async function mitPdf<T>(pdf: Uint8Array, dauer: number, lesen: (leser: PdfReader, quelle: PdfSource, signal: AbortSignal) => Promise<T>): Promise<T> {
  const { leser, ende } = pdfLeser();
  const quelle = { key: sha256Of(pdf), load: () => pdf };
  const zeitlimit = AbortSignal.timeout(dauer);
  const signal = AbortSignal.any([ende.signal, zeitlimit]);
  try {
    return await lesen(leser, quelle, signal);
  } catch (error) {
    if (isPdfError(error) && error.code === "aborted") throw new PdfError(zeitlimit.aborted ? "timeout" : "closed");
    throw error;
  }
}
