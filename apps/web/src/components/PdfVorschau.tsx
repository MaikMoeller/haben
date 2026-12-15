import { useSyncExternalStore } from "react";
import { NewTabLink } from "./NewTabLink.tsx";

const nieAendern = () => () => {};

/**
 * Ob der Browser PDFs auf der Seite zeigt (HTML, „PDF viewing support“): false etwa in Chrome mit „PDFs herunterladen“, in
 * Firefox ohne pdf.js und in Headless-Browsern. Ältere Browser kennen die Angabe nicht und gelten als ja. Beim Rendern auf dem
 * Server und beim Hydrieren null: Erst der Browser weiß es.
 */
function usePdfAnzeige(): boolean | null {
  return useSyncExternalStore(
    nieAendern,
    () => navigator.pdfViewerEnabled !== false,
    () => null,
  );
}

/**
 * Gespeichertes PDF auf der Seite von Rechnung, Angebot und Lieferschein (#2113); ein Beleg steht in der Seitenansicht. Darunter „PDF öffnen“ in einem eigenen Tab, für
 * Browser, die eingebettet nur die erste Seite zeigen (Safari auf dem iPad); am Handy steht nur der Knopf. Ohne PDF-Anzeige
 * im Browser bliebe der Rahmen leer: dann eine Karte mit „PDF öffnen“ und kein Rahmen, der das PDF lädt. Herunterladen
 * steht im Seitenkopf dieser Seiten, nicht in der Vorschau unter „Zugeordnet“ auf der Bankseite (#2187): Dort führt
 * der Text der Zuordnung auf die Seite der Rechnung. Bis der Browser das sagt, steht ein leerer Rahmen in
 * derselben Größe da, damit nichts springt.
 */
export function PdfVorschau({ src, title }: { src: string; title: string }) {
  const anzeige = usePdfAnzeige();
  if (anzeige === false) {
    return (
      <section className="card pdf-ersatz" aria-label="PDF">
        <p className="muted" style={{ margin: 0 }}>
          Dein Browser zeigt das PDF hier nicht an.
        </p>
        <div className="actions">
          <NewTabLink className="btn" href={src}>
            PDF öffnen
          </NewTabLink>
        </div>
      </section>
    );
  }
  return (
    <section className="pdf-vorschau" aria-label="PDF">
      {anzeige === null ? <div className="pdf-frame" /> : <iframe className="pdf-frame" src={`${src}#view=Fit`} title={title} />}
      <NewTabLink className="btn pdf-open" href={src}>
        PDF öffnen
      </NewTabLink>
    </section>
  );
}
