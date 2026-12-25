import { useState } from "react";
import { beschreibungAus, beschreibungTeilen, nochPlatz, pflichtfelderDer } from "../lib/pflichtfelder.ts";
import { pflichtfeldSchluessel } from "../lib/pflichtfelder-editor.ts";
import type { LineState } from "../lib/editor-lines.ts";
import type { ArticleOption } from "./ArticleCombobox.tsx";
import { Field } from "./Field.tsx";
import { LineDetailField } from "./LineDescription.tsx";

/**
 * Pflichtfelder des Artikels (#1142) und Beschreibung einer Position, wo eine Rechnung entsteht. Beide stehen in `detail`:
 * Jedes Pflichtfeld ist dort eine Zeile „Seriennummer: ABC123“, das Feld „Beschreibung“ zeigt den übrigen Text.
 */
export function LineDetailWithRequired({
  line,
  nummer,
  articles,
  error,
  onChange,
}: {
  line: LineState;
  nummer: string;
  articles: readonly ArticleOption[];
  /** Fehler je Feld aus useSubmitCheck */
  error: (key: string) => string | undefined;
  onChange: (detail: string) => void;
}) {
  const namen = pflichtfelderDer(line, articles);
  const { text, werte } = beschreibungTeilen(line.detail, namen);
  // Beim Tippen bleibt die Beschreibung, wie sie ist: Eine Zeile „Seriennummer: …“ wandert erst beim Verlassen in ihr Feld,
  // sonst verschwände sie unter dem Cursor. `detail` erkennt, ob seitdem etwas anderes die Position geändert hat
  const [getippt, setGetippt] = useState<{ text: string; werte: string[]; detail: string } | null>(null);
  const eingabe = getippt?.detail === line.detail ? getippt : { text, werte };
  const platz = nochPlatz(line.detail);
  return (
    <>
      {namen.length > 0 && (
        <div className="line-pflichtfelder">
          {namen.map((name, i) => {
            // Ein leeres Feld hat noch keine Zeile: Name, Doppelpunkt und Umbruch kommen mit dem ersten Zeichen dazu
            const maxLength = werte[i] ? werte[i].length + platz : Math.max(0, platz - name.length - 3);
            const voll = werte[i]!.length >= maxLength;
            return (
              <Field
                key={name}
                className="line-cell"
                label={name}
                hint={voll ? "Kein Platz mehr, kürze die Beschreibung." : undefined}
                error={error(pflichtfeldSchluessel(line.key, i))}
              >
                {(control) => (
                  <input
                    {...control}
                    aria-label={`${name} zu Position ${nummer}`}
                    // Ohne `required`: Der Entwurf lässt sich auch ohne die Angabe speichern
                    aria-required="true"
                    value={werte[i]}
                    maxLength={maxLength}
                    autoComplete="off"
                    onChange={(e) => onChange(beschreibungAus(text, namen, werte.with(i, e.target.value)))}
                  />
                )}
              </Field>
            );
          })}
        </div>
      )}
      <LineDetailField
        lineNumber={nummer}
        value={eingabe.text}
        maxLength={eingabe.text.length + platz}
        onBlur={() => setGetippt(null)}
        onChange={(neu) => {
          const detail = beschreibungAus(neu, namen, eingabe.werte);
          setGetippt({ text: neu, werte: eingabe.werte, detail });
          onChange(detail);
        }}
      />
    </>
  );
}
