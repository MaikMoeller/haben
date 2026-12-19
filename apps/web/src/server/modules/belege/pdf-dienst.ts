import type { PdfReader } from "@speicherstadt/pdf";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { belegseiten } from "./belegseiten-merker.ts";
import { ersteSeite, type Vorschaubild, vorschaubilder } from "./vorschaubild.ts";

// Merker und Kontingent eines Nutzers gehören zu allen Aufrufwegen, auch über getrennte Nitro-Bundles.
const DIENST = Symbol.for("haben.belegseiten");
const prozessweit = globalThis as { [DIENST]?: { leser: PdfReader; fuerNutzer: ReturnType<typeof belegseiten>; bild: Vorschaubild } };

export function pdfDienst() {
  const { leser, ende } = pdfLeser();
  const vorhanden = prozessweit[DIENST];
  if (vorhanden?.leser === leser) return vorhanden;
  const bild = vorschaubilder((quelle) => ersteSeite(leser, quelle, ende.signal));
  prozessweit[DIENST] = { leser, fuerNutzer: belegseiten(leser), bild };
  return prozessweit[DIENST];
}

export function schliesseBelegseiten(): void {
  schliessePdfLeser();
  delete prozessweit[DIENST];
}
