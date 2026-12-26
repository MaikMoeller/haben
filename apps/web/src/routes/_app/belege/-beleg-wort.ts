import { parseDateSearch, parseEuro } from "@haben/core";
import { saetzeOhnePosition } from "./-beleg-pruefung.ts";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/**
 * Das Feld, das ein gewähltes Wort der Vorschau füllt (#2289): Lieferant, Rechnungsnummer, Belegdatum, Gesamt laut
 * Beleg oder die Umsatzsteuer laut Beleg eines Satzes (`satz:1900` für 19 %)
 */
export type WortZiel = "lieferant" | "nummer" | "datum" | "gesamt" | `satz:${number}`;

/** Die Sätze, für die das Formular „Umsatzsteuer laut Beleg“ hat: aus den Positionen und ohne Position; bei § 13b keine */
export function steuerSaetze(f: DocumentFormState): number[] {
  if (f.reverseCharge) return [];
  return [...(f.saetze ?? []).map((s) => s.taxRate), ...saetzeOhnePosition(f, false)];
}

/**
 * Das Ziel, das gilt: das gewählte, solange das Formular ein Feld dafür hat. Verschwindet der Satz (etwa bei § 13b oder
 * einer gelöschten Position), gilt die Rechnungsnummer; käme der Satz zurück, bliebe es dabei.
 */
export function gewaehltesZiel(gewaehlt: WortZiel, saetze: readonly number[]): WortZiel {
  if (!gewaehlt.startsWith("satz:")) return gewaehlt;
  return saetze.includes(Number(gewaehlt.slice("satz:".length))) ? gewaehlt : "nummer";
}

/** Der Text, den das Wort in das Feld setzt; null, wenn das Wort dafür nicht passt */
export function wortAlsWert(ziel: WortZiel, wort: string): string | null {
  const text = wort.trim();
  if (text === "") return null;
  if (ziel === "lieferant" || ziel === "nummer") return text;
  if (ziel === "datum") return parseDateSearch(text);
  return parseEuro(text) === null ? null : text;
}

/**
 * Trägt das Wort in das Feld des Formulars ein. Gibt false zurück, wenn es nicht geht: Das Wort passt nicht, die
 * Felder sind gesperrt (Auslesung, Speichern) oder die Umsatzsteuer dieses Satzes steht im Formular nicht.
 */
export function eintragenWort(f: DocumentFormState, ziel: WortZiel, wort: string): boolean {
  const text = wortAlsWert(ziel, wort);
  if (text === null || f.fieldsDisabled) return false;
  if (ziel === "lieferant") f.touch(f.typeSupplierName)(text);
  else if (ziel === "nummer") f.touch(f.setInvoiceNumber)(text);
  else if (ziel === "datum") f.touch(f.setDocumentDate)(text);
  else if (ziel === "gesamt") f.touch(f.setGesamt)(text);
  else {
    // Wie im Feld „laut Beleg“ der Summen: Die Steuer, die man einträgt, gilt statt der gerechneten
    const satz = Number(ziel.slice("satz:".length));
    if (!steuerSaetze(f).includes(satz)) return false;
    f.steuerGehalten.current.delete(satz);
    f.setSteuerLautBeleg((prev) => ({ ...prev, [satz]: text }));
    f.setDirty(true);
  }
  return true;
}
