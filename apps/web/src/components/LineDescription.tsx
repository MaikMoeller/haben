import { LINE_DETAIL_MAX } from "@haben/core";
import { useState } from "react";
import { FormattedTextarea } from "./FormattedTextarea.tsx";
import { Icon } from "./Icon.tsx";

// Beschreibung einer Position in Rechnung, Angebot und Vorlage einer wiederkehrenden Rechnung (#358, #2642): leer steht
// sie hinter „Beschreibung ergänzen“, mit Inhalt oder nach dem Klick als Feld

/** Mehrzeilige Beschreibung unter der Bezeichnung; `fokus` nur nach „Beschreibung ergänzen“, das Feld erscheint dann erst */
export function LineDescription({
  nummer,
  value,
  fokus,
  maxLength = LINE_DETAIL_MAX,
  onBlur,
  onChange,
}: {
  nummer: string;
  value: string;
  fokus: boolean;
  maxLength?: number | undefined;
  onBlur?: (() => void) | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <FormattedTextarea
      className="line-detail"
      rows={value ? Math.min(6, value.split("\n").length) : 1}
      placeholder={`Beschreibung zu Position ${nummer}`}
      aria-label={`Beschreibung zu Position ${nummer} (optional)`}
      value={value}
      maxLength={maxLength}
      onBlur={onBlur}
      autoFocus={fokus}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * Beschreibung samt Knopf, wie in allen Editoren (#358): Leer steht „Beschreibung ergänzen“ da. Einmal gezeigt, bleibt das
 * Feld, auch wieder geleert: Jede Eingabe hält es offen, sonst verschwände ein vorbelegtes Feld (Artikel, gespeicherter
 * Entwurf) unter dem Fokus. `editable` false (festgeschrieben): kein Knopf, eine vorhandene Beschreibung bleibt sichtbar.
 * `maxLength` und `onBlur` nur neben den Pflichtfeldern des Artikels (LineDetailWithRequired.tsx)
 */
export function LineDetailField(props: {
  lineNumber: string;
  value: string;
  editable?: boolean;
  maxLength?: number;
  onBlur?: () => void;
  onChange: (value: string) => void;
}) {
  const { lineNumber, value, editable = true } = props;
  const [open, setOpen] = useState(false);
  if (value !== "" || open)
    return (
      <LineDescription
        nummer={lineNumber}
        value={value}
        fokus={open && value === ""}
        maxLength={props.maxLength}
        onBlur={props.onBlur}
        onChange={(detail) => {
          setOpen(true);
          props.onChange(detail);
        }}
      />
    );
  if (!editable) return null;
  return (
    <div className="line-add">
      <AddDescription nummer={lineNumber} onClick={() => setOpen(true)} />
    </div>
  );
}

/** Knopf statt eines dauerhaft leeren Felds */
export function AddDescription({ nummer, onClick }: { nummer: string; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-ghost btn-sm" aria-label={`Beschreibung ergänzen zu Position ${nummer}`} onClick={onClick}>
      <Icon name="plus" size={16} /> Beschreibung ergänzen
    </button>
  );
}
