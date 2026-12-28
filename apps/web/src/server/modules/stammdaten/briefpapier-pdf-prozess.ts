import { dateiProzess } from "../../datei-prozess.ts";
import { fileURLToPath } from "node:url";
import type { BriefpapierPruefung } from "@haben/dokumente";
import type { LetterheadOptions } from "@haben/core";

export const BRIEFPAPIER_PDF_TIMEOUT_MS = 15_000;
export const BRIEFPAPIER_PDF_MAX_MEMORY_BYTES = 512 * 1024 * 1024;
const MAX_WARTENDE_PRUEFUNGEN = 4;
const workerQuelle = fileURLToPath(new URL("./briefpapier-pdf-worker.ts", import.meta.url));
const warteschlange: { aktuell: Promise<void> } = { aktuell: Promise.resolve() };
const wartende = { anzahl: 0 };

type Auftrag =
  | { aktion: "pruefen"; bytes: string }
  | { aktion: "einbetten"; pdf: string; briefpapier: string; optionen?: Pick<LetterheadOptions, "backgroundPages"> };
type Antwort = BriefpapierPruefung | { pdf: string } | { fehler: string };

function starte(auftrag: Auftrag): Promise<Antwort> {
  const worker = process.env.BRIEFPAPIER_PDF_WORKER_PATH ?? workerQuelle;
  return dateiProzess<Antwort>(worker, auftrag, BRIEFPAPIER_PDF_TIMEOUT_MS, BRIEFPAPIER_PDF_MAX_MEMORY_BYTES);
}

/** Führt PDF-lib-Prüfungen einzeln in einem kurzlebigen, speicher- und zeitbegrenzten Prozess aus. */
export function pruefeBriefpapierPdfBegrenzt(bytes: Uint8Array): Promise<BriefpapierPruefung> {
  if (wartende.anzahl >= MAX_WARTENDE_PRUEFUNGEN + 1)
    return Promise.resolve({ geeignet: false, gruende: ["Der PDF-Prüfer ist gerade ausgelastet. Bitte später erneut versuchen."] });
  wartende.anzahl++;
  const ergebnis = warteschlange.aktuell
    .then(() => starte({ aktion: "pruefen", bytes: Buffer.from(bytes).toString("base64") }))
    .then((antwort) => ("geeignet" in antwort ? antwort : { geeignet: false, gruende: ["Der PDF-Prüfprozess ist fehlgeschlagen."] }))
    .catch(() => ({ geeignet: false, gruende: ["Der PDF-Prüfprozess ist fehlgeschlagen."] }));
  warteschlange.aktuell = ergebnis.then(
    () => undefined,
    () => undefined,
  );
  return ergebnis.finally(() => wartende.anzahl--);
}

/** Führt auch das Einbetten des nicht vertrauenswürdigen PDF-Briefpapiers außerhalb des App-Prozesses aus. */
export function unterlegeBriefpapierBegrenzt(
  pdf: Uint8Array,
  briefpapier: Uint8Array,
  optionen?: Pick<LetterheadOptions, "backgroundPages">,
): Promise<Uint8Array> {
  if (wartende.anzahl >= MAX_WARTENDE_PRUEFUNGEN + 1) return Promise.reject(new Error("Der PDF-Prüfer ist gerade ausgelastet. Bitte später erneut versuchen."));
  wartende.anzahl++;
  const auftrag: Auftrag = {
    aktion: "einbetten",
    pdf: Buffer.from(pdf).toString("base64"),
    briefpapier: Buffer.from(briefpapier).toString("base64"),
    ...(optionen ? { optionen } : {}),
  };
  const ergebnis = warteschlange.aktuell
    .then(() => starte(auftrag))
    .then((antwort) => {
      if ("pdf" in antwort) return new Uint8Array(Buffer.from(antwort.pdf, "base64"));
      throw new Error("fehler" in antwort ? antwort.fehler : "Das PDF-Briefpapier ließ sich nicht einbetten.");
    });
  warteschlange.aktuell = ergebnis.then(
    () => undefined,
    () => undefined,
  );
  return ergebnis.finally(() => wartende.anzahl--);
}
