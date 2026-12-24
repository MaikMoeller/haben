import type { Seitenbild } from "./belegseiten-merker.ts";

/** Antwort der Routen für Seitenbilder: nie zwischengespeichert, nie als Dokument ausgeführt */
export function seitenbildAntwort(bild: Seitenbild | null | "ausgelastet"): Response {
  if (bild === "ausgelastet") return new Response("Vorschau ausgelastet", { status: 429, headers: { "Cache-Control": "no-store" } });
  if (!bild) return new Response("Nicht gefunden", { status: 404 });
  return new Response(new Uint8Array(bild.bytes), {
    headers: {
      "Content-Type": bild.typ,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
    },
  });
}
