import { type ReactNode, useId, useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

const DOCS = "https://haben.app/elster-mit-erweiterung.html";

/**
 * Ohne eigene Hersteller-ID: die Werte einer Erklärung oder Voranmeldung in die Zwischenablage, für die Erweiterung,
 * die sie in Mein ELSTER einträgt. Abgeschickt wird dort, von Hand. `load` holt die Werte vom Server. `sperrgrund` sperrt
 * den Knopf und steht als Satz darüber, mit Link dorthin, wo er sich beheben lässt (DESIGN.md › Gesperrte Knöpfe).
 */
export function MeinElsterWerte({ load, label, sperrgrund }: { load: () => Promise<{ felder: unknown[] }>; label: string; sperrgrund: ReactNode }) {
  const { busy, notice, run } = useAction();
  const [copied, setCopied] = useState<number | null>(null);
  const grundId = useId();

  const copy = () =>
    run(async () => {
      const werte = await load();
      await navigator.clipboard.writeText(JSON.stringify(werte));
      setCopied(werte.felder.length);
    });

  return (
    <section className="card stack" aria-label={`${label} in Mein ELSTER`} style={{ gap: 8 }}>
      <h3 style={{ margin: 0 }}>In Mein ELSTER eintragen</h3>
      <p className="small muted" style={{ margin: 0 }}>
        Ohne eigene Hersteller-ID: Werte kopieren und in der Erweiterung „Haben für Mein ELSTER“ einfügen. Sie trägt jede Seite des Formulars {label} aus,
        prüfen und absenden machst du in Mein ELSTER. <NewTabLink href={DOCS}>Anleitung</NewTabLink>
      </p>
      {sperrgrund && (
        <p id={grundId} className="small" style={{ margin: 0 }}>
          {sperrgrund}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          onClick={() => void copy()}
          disabled={busy || Boolean(sperrgrund)}
          aria-describedby={sperrgrund ? grundId : undefined}
        >
          {copied === null ? "Werte für Mein ELSTER kopieren" : `${copied} Werte kopiert`}
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </section>
  );
}
