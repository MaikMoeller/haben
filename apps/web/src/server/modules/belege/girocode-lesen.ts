import { fileURLToPath } from "node:url";
import { type GelesenerGirocode, leseGirocode } from "@haben/core";
import { dateiProzess } from "../../datei-prozess.ts";
import { env } from "../../env.ts";
import { mitPdf } from "../../pdf-leser.ts";
import type { DocumentKind } from "../../storage.ts";
import { flaecheErlaubt } from "./bildflaeche.ts";

const DAUER_MS = 5000;
const SPEICHER = 384 * 1024 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;
const workerQuelle = fileURLToPath(new URL("./girocode-worker.ts", import.meta.url));

async function ausBild(bytes: Uint8Array, pdf: boolean, bis: number) {
  const dauer = bis - Date.now();
  if (dauer <= 0 || bytes.length > MAX_BYTES) return null;
  const worker = env().GIROCODE_WORKER_PATH ?? workerQuelle;
  const auftrag = { bild: Buffer.from(bytes).toString("base64"), pdf };
  const antwort = await dateiProzess<{ daten: number[] | null }>(worker, auftrag, dauer, SPEICHER);
  return "daten" in antwort && antwort.daten ? leseGirocode(Uint8Array.from(antwort.daten)) : null;
}

async function suchen(bytes: Uint8Array, art: DocumentKind, bis: number, seitenzahl?: number) {
  const dauer = bis - Date.now();
  if (dauer <= 0) return null;
  if (art !== "pdf") return ausBild(bytes, false, bis);
  return mitPdf(bytes, dauer, async (leser, quelle, signal) => {
    const seiten = seitenzahl ?? (await leser.pageCount(quelle, { signal }));
    for (const seite of new Set([1, seiten])) {
      if (signal.aborted) return null;
      const bild = await leser.pageImage(quelle, seite, { longestEdge: 1800, format: "png", signal });
      const code = await ausBild(bild.bytes, true, bis);
      if (code) return code;
    }
    return null;
  });
}

// Wie beim Briefpapier immer nur ein Bildprozess. Das Zeitbudget schließt Warten und PDF-Lesen ein.
const schlange = { ende: Promise.resolve(), anzahl: 0 };

/** Eine optionale Lesehilfe. Ohne lesbaren Code und bei Überlastung läuft die normale Belegerfassung weiter. */
export async function girocodeLesen(bytes: Uint8Array, art: DocumentKind, seitenzahl?: number): Promise<GelesenerGirocode | null> {
  if (bytes.length > MAX_BYTES || schlange.anzahl >= 5) return null;
  if (art !== "pdf" && art !== "heic") {
    if (art !== "jpeg" && art !== "png" && art !== "webp") return null;
    if (!flaecheErlaubt(bytes, art === "jpeg" ? "jpg" : art)) return null;
  }
  const bis = Date.now() + DAUER_MS;
  schlange.anzahl++;
  const auftrag = schlange.ende.then(() => suchen(bytes, art, bis, seitenzahl)).catch(() => null);
  schlange.ende = auftrag.then(() => {
    schlange.anzahl--;
  });
  return auftrag;
}
