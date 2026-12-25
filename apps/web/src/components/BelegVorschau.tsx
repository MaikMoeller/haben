import type { ReactNode } from "react";
import { Belegansicht, type WortKlick } from "./Belegansicht.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

/**
 * Vorschau eines Belegs: PDF und Bild in der Belegansicht (#2155), sonst (XML, HEIC) der Weg zur Datei. Auf der Belegseite
 * neben dem Formular, im Fenster der Belegliste und auf der Bankseite in der Vorschau unter „Zugeordnet“ (#2187).
 * `onWort` meldet ein angeklicktes oder mit Enter gewähltes Wort eines PDF mit Textebene samt Lage und Seite; `wahl` steht über den Seiten (#2289).
 */
export function BelegVorschau({ beleg, onWort, wahl }: { beleg: { id: string; mimeType: string; filename: string }; onWort?: WortKlick; wahl?: ReactNode }) {
  const datei = `/api/beleg/${beleg.id}`;
  // key: Zoom, Drehung und geladene Seiten gehören zu einem Beleg, der nächste beginnt neu
  if (beleg.mimeType === "application/pdf") {
    return <Belegansicht key={beleg.id} quelle={{ art: "pdf", belegId: beleg.id }} oeffnen={datei} onWort={onWort} wahl={wahl} />;
  }
  if (beleg.mimeType.startsWith("image/") && beleg.mimeType !== "image/heic") {
    return <Belegansicht key={beleg.id} quelle={{ art: "bild", src: datei, alt: `Beleg ${beleg.filename}` }} oeffnen={datei} />;
  }
  return (
    <section className="card">
      <p className="muted" style={{ margin: 0 }}>
        Für {beleg.mimeType === "application/xml" ? "XML-Rechnungen" : "dieses Format"} gibt es keine Vorschau.{" "}
        <NewTabLink href={datei}>Datei öffnen</NewTabLink>
      </p>
    </section>
  );
}
