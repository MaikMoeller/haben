import { useRef, useState } from "react";
import { artikelbildAusDatei, artikelbildUrl } from "../lib/artikelbild.ts";
import { errorMessage } from "../lib/format.ts";
import { Field } from "./Field.tsx";
import { FilePicker } from "./FilePicker.tsx";

/** Was mit dem Bild beim Speichern geschieht */
export interface ArticleImageDraft {
  /** Neu gewählt: `data:`-Adresse des verkleinerten Bilds */
  neu?: string;
  /** Das gespeicherte Bild soll weg; gilt weiter, wenn eine neue Auswahl scheitert oder verworfen wird */
  entfernt: boolean;
  /** Hält das Speichern auf: Das Bild wird noch verkleinert oder ließ sich nicht lesen */
  fehler: string | null;
}

/** Inhalt für saveArticle: Base64 ohne das Präfix der `data:`-Adresse, null = löschen, undefined = bleibt */
export const imageInput = ({ neu, entfernt }: ArticleImageDraft) => (neu ? neu.slice(neu.indexOf(",") + 1) : entfernt ? null : undefined);

/** Bild des Artikels für Angebote (#3342): wählen, ansehen, entfernen; gespeichert wird es mit dem Formular */
export function ArticleImageField({
  sha256,
  draft,
  onChange,
  error,
}: {
  sha256: string | null;
  draft: ArticleImageDraft;
  onChange: (draft: ArticleImageDraft) => void;
  /** Fehler nach dem Druck auf Speichern */
  error: string | undefined;
}) {
  const eingabe = useRef<HTMLInputElement>(null);
  // Ein neuer Schlüssel leert die Dateiauswahl samt Namen; die Nummer sagt auch, ob ein langsames Verkleinern noch zählt
  const [auswahl, setAuswahl] = useState(0);
  const laufend = useRef(0);
  const [unlesbar, setUnlesbar] = useState<string>();
  const { entfernt } = draft;
  const url = draft.neu ?? (sha256 && !entfernt ? artikelbildUrl(sha256) : null);
  const gewaehlt = draft.neu !== undefined || draft.fehler !== null;

  async function waehlen(datei: File | undefined) {
    laufend.current += 1;
    const lauf = laufend.current;
    setUnlesbar(undefined);
    if (!datei) return onChange({ entfernt, fehler: null });
    onChange({ entfernt, fehler: "Das Bild wird noch verkleinert, gleich noch einmal speichern." });
    const fertig = await artikelbildAusDatei(datei).then(
      (neu) => ({ neu, fehler: null }),
      (e: unknown) => ({ fehler: errorMessage(e) }),
    );
    if (lauf !== laufend.current) return;
    if (fertig.fehler) setUnlesbar(fertig.fehler);
    onChange({ entfernt, ...fertig });
  }

  /** Eine neue Auswahl fällt weg, dann gilt wieder das gespeicherte Bild; ohne neue Auswahl geht dieses */
  function wegnehmen() {
    laufend.current += 1;
    setUnlesbar(undefined);
    setAuswahl((n) => n + 1);
    onChange({ entfernt: entfernt || !gewaehlt, fehler: null });
    // Der Knopf kann mit dem Bild verschwinden
    requestAnimationFrame(() => eingabe.current?.focus());
  }

  return (
    <Field
      label="Bild für Angebote (optional)"
      hint="PNG oder JPEG, Haben verkleinert es. Im Angebot steht es unter der Bezeichnung, auf Rechnungen nicht."
      error={unlesbar ?? error}
      announceError
      style={{ gridColumn: "1 / -1" }}
    >
      {(control) => (
        <div className="artikelbild-feld">
          {url && <img className="artikelbild" src={url} alt="Bild des Artikels" />}
          <FilePicker
            key={auswahl}
            {...control}
            inputRef={eingabe}
            accept="image/png,image/jpeg"
            leer={url ? "Kein neues Bild gewählt" : undefined}
            onChange={(event) => void waehlen(event.target.files?.[0])}
          />
          {(url || gewaehlt) && (
            <button type="button" className="btn btn-sm" onClick={wegnehmen}>
              {gewaehlt ? "Auswahl verwerfen" : "Bild entfernen"}
            </button>
          )}
        </div>
      )}
    </Field>
  );
}
