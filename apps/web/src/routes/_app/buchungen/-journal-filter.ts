import { suchform, suchformNadel } from "../../../lib/volltext.ts";

/**
 * Filter der Buchungsliste für den Suchtext (#3447): Buchungstext und Kontonamen ohne Punkt, Bindestrich, Leerzeichen
 * und Akzent („ABC“ findet „A.B.C.“, „Muller“ findet „Müller“). Bei Datum, Betrag und einer Eingabe ohne Buchstaben
 * und Ziffern (etwa nur „.“) bleibt es beim wörtlichen Vergleich; ein leeres Feld lässt alles stehen.
 */
export function journalPasst(text: string, kontonamen: readonly string[], query: string): boolean {
  const nadel = suchformNadel(query);
  if (nadel !== null) return suchform(text).includes(nadel) || kontonamen.some((name) => suchform(name).includes(nadel));
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return text.toLowerCase().includes(q) || kontonamen.some((name) => name.toLowerCase().includes(q));
}

/** Konten haben vier bis acht Ziffern; das Feld nimmt nicht mehr an als die Adresse, sonst zeigte sie die Fehlerseite */
export const KONTO_STELLEN = 8;
