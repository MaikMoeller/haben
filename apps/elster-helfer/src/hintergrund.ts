/*
 * Hintergrund der Erweiterung (in Chrome und Edge ein Service Worker, in Firefox eine Hintergrundseite): beantwortet
 * die Nachrichten der Inhaltsskripte aus sitzung.ts mit dem Sitzungsspeicher. Warum nicht direkt, steht dort.
 */
import type { Nachricht, Sitzung } from "./sitzung.ts";

async function beantworten(nachricht: Nachricht): Promise<Sitzung | null> {
  if (nachricht.art === "lesen") return (await chrome.storage.session.get(["werte", "gefunden"])) as Sitzung;
  await chrome.storage.session.set({ gefunden: nachricht.gefunden });
  return null;
}

chrome.runtime.onMessage.addListener((nachricht: Nachricht, absender, antworten) => {
  // Nur die eigenen Inhaltsskripte; Seiten und andere Erweiterungen erreichen onMessage ohnehin nicht
  if (absender.id !== chrome.runtime.id || (nachricht?.art !== "lesen" && nachricht?.art !== "gefunden")) return false;
  void beantworten(nachricht).then(antworten);
  // Die Antwort kommt asynchron
  return true;
});
