/*
 * Die Werte aus Haben liegen in storage.session: nur im Speicher, weg nach dem Schließen des Browsers. Das Popup liest
 * und schreibt dort selbst. Die Inhaltsskripte fragen den Hintergrund (hintergrund.ts) per Nachricht: Firefox gibt
 * storage.session Inhaltsskripten nicht frei und kennt storage.session.setAccessLevel nicht (MDN, „storage.session“ und
 * Browser-Kompatibilität von „StorageArea.setAccessLevel“). So läuft derselbe Weg in Chrome, Edge und Firefox.
 */
import type { MeinElsterWerte } from "./fill.ts";

/** Gespeicherter Stand: die Werte aus Haben und je Formular die Kennungen, deren Feld schon auf einer Seite stand */
export interface Sitzung {
  werte?: MeinElsterWerte;
  gefunden?: Record<string, string[]>;
}

/** Was ein Inhaltsskript den Hintergrund fragen darf: mehr nicht, die Werte setzt nur das Popup */
export type Nachricht = { art: "lesen" } | { art: "gefunden"; gefunden: Record<string, string[]> };

export function sitzungLesen(): Promise<Sitzung> {
  return chrome.runtime.sendMessage<Nachricht, Sitzung>({ art: "lesen" });
}

export async function gefundenSpeichern(gefunden: Record<string, string[]>): Promise<void> {
  await chrome.runtime.sendMessage<Nachricht>({ art: "gefunden", gefunden });
}
