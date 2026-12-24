import { type CSSProperties, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { waehltMitChange } from "../lib/bei-eingabe.ts";
import { type Eingabe, eingabeFehler, FELD_GUELTIG, fehlerNachEreignis } from "../lib/felder-pruefen.ts";

/** Gehört aufs Eingabefeld, damit Feldname, Hinweis und Fehler mit ihm verbunden sind */
export interface FieldControlProps {
  id: string;
  "aria-describedby": string | undefined;
  "aria-invalid": true | undefined;
}

/**
 * Feldname, Eingabefeld und Hinweis in der Form, die alle Formulare teilen. Mehrere Eingaben unter einem Namen
 * (Optionsfelder, Kästchen) gehören in `FieldGroup`.
 *
 * Bewusst kein umschließendes `<label>`: Dessen Fläche reicht über die ganze Zeile, ein Klick neben den Feldnamen träfe
 * das Feld, und ein Hinweis darin würde zum zugänglichen Namen des Felds. Hier ist das `<label>` nur so breit wie der
 * Feldname (`.field-label`).
 *
 * children bekommt die Eigenschaften und gibt sie ans Feld weiter, so geht es für `input`, `select` und eigene Komponenten
 * gleich; das `<label>` hat die id `<id>-label`, damit eine aufgeklappte Liste (`Select`) denselben Namen trägt.
 * describedBy nennt Hinweise, die außerhalb stehen, etwa einen gemeinsamen für zwei Felder. announceError liest einen
 * Fehler sofort vor, wenn er erst nach einer Aktion erscheint und der Fokus bleibt, etwa eine Antwort des Servers; beim
 * Tippen wäre das zu viel. Fehler aus useSubmitCheck brauchen es nicht: Der Fokus geht ins Feld und liest sie mit.
 * Mit announceError="polite" steht die Live-Region schon vor einer Auswahl bereit, die den Fehler ändern kann.
 * announceHint sagt einen Hinweis an, der die Folge einer Auswahl oder einer Änderung an einem anderen Feld nennt und
 * erst danach erscheint oder wechselt; nicht für Hinweise, die beim Tippen im Feld mitlaufen (DESIGN.md › Felder).
 * className und style gehören an die Hülle, etwa für `gridColumn`. hideLabel nimmt den Feldnamen aus dem Bild, er
 * bleibt für Screenreader und Sprachsteuerung (Suchfelder ohne sichtbare Beschriftung). `id` ersetzt die erzeugte, wo
 * andere Teile das Feld über sie finden, etwa eine Position des Belegs über `position-betrag-<key>`, oder
 * `PlaceholderField`, dessen Menü und Liste nach „{“ in das Feld schreiben. Ohne `error` zeigt das Feld selbst, was eine
 * Regel am Eingabefeld meldet (`required`, `pattern`, `min` …), sobald `felderPruefen` sie beim Absenden prüft
 * (`useConstraintError`).
 */
export function Field({
  label,
  labelEnd,
  hint,
  error,
  describedBy,
  announceError = false,
  announceHint = false,
  hideLabel = false,
  className,
  style,
  id: idProp,
  children,
}: {
  label: ReactNode;
  /** Steht rechts in der Zeile des Feldnamens, etwa der Knopf „Platzhalter“ (PlaceholderField) */
  labelEnd?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  describedBy?: string | undefined;
  announceError?: boolean | "polite";
  announceHint?: boolean;
  hideLabel?: boolean;
  className?: string;
  style?: CSSProperties;
  id?: string;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const generatedId = useId();
  const id = idProp ?? generatedId;
  const wrapper = useRef<HTMLDivElement>(null);
  const constraintError = useConstraintError(wrapper, labelName);
  const notes = fieldNotes(id, { hint, error: error ?? constraintError ?? undefined, describedBy, announceError, announceHint });
  const labelEl = (
    <label id={`${id}-label`} className={labelClassName(hideLabel)} htmlFor={id}>
      {label}
    </label>
  );
  return (
    <div ref={wrapper} className={className ? `field ${className}` : "field"} style={style}>
      {labelEnd ? (
        <div className="field-label-row">
          {labelEl}
          {labelEnd}
        </div>
      ) : (
        labelEl
      )}
      {children({ id, "aria-describedby": notes.describedBy, "aria-invalid": notes.invalid })}
      {notes.elements}
    </div>
  );
}

/**
 * Fehler und Hinweis unter dem Inhalt, wie `Field` und `FieldGroup` sie zeigen: erst der Fehler, darunter der Hinweis.
 * describedBy nennt zuerst den Fehler, damit der Screenreader ihn nicht erst nach einem langen Hinweis liest (#3147),
 * dann was von außerhalb kommt, denn das kann auch eine Meldung sein (Banner in `MigrationVerbindung`), zuletzt den
 * eigenen Hinweis. describedBy und invalid gehören an das, was den Feldnamen trägt (Eingabefeld oder `fieldset`).
 * Mit announceHint steht der Hinweis immer da, mit `aria-live="polite"`: Eine Live-Region sagt nur an, was sich in ihr
 * ändert, nachdem sie im DOM war. Ohne Text bleibt sie leer, nimmt keinen Platz (`styles.css`) und fehlt in describedBy.
 * Kein `role="status"`: Den trägt im Formular die Meldung nach dem Speichern, und die bleibt so eindeutig (#3156).
 */
export function fieldNotes(
  id: string,
  {
    hint,
    error,
    describedBy,
    announceError,
    announceHint,
  }: { hint: ReactNode; error: ReactNode; describedBy: string | undefined; announceError: boolean | "polite"; announceHint: boolean },
) {
  const hintId = hint ? `${id}-hint` : undefined;
  const polite = announceError === "polite";
  const errorId = error ? `${id}-error` : undefined;
  return {
    describedBy: [errorId, describedBy, hintId].filter(Boolean).join(" ") || undefined,
    invalid: errorId ? (true as const) : undefined,
    elements: (
      <>
        {(errorId || polite) && (
          <span
            id={`${id}-error`}
            className={errorId ? "field-error" : undefined}
            role={announceError === true ? "alert" : undefined}
            aria-live={polite ? "polite" : undefined}
          >
            {error}
          </span>
        )}
        {(hintId || announceHint) && (
          <span id={`${id}-hint`} className="field-hint" aria-live={announceHint ? "polite" : undefined}>
            {hintId ? hint : null}
          </span>
        )}
      </>
    ),
  };
}

export const labelClassName = (hideLabel: boolean) => (hideLabel ? "field-label visually-hidden" : "field-label");

/**
 * Die Meldung einer Regel am Feld (`eingabeFehler`), sobald `ungueltigeFelder` es beim Absenden prüft: `invalid` setzt sie,
 * `FELD_GUELTIG` (auch dort ausgelöst) an derselben Eingabe nimmt sie wieder weg, falls der Wert ohne Eingabe kam (Kalender
 * von `DatumFeld`).
 * Nach dem ersten Fehler folgt sie der Eingabe und dem Verlassen des Felds, vorher meldet Tippen nichts. `fieldName` liefert
 * den Namen für die Meldung, im Bereich `wrapper`.
 */
export function useConstraintError(wrapper: RefObject<HTMLElement | null>, fieldName: (element: HTMLElement) => string): string | null {
  const [error, setError] = useState<string | null>(null);
  const name = useRef(fieldName);
  name.current = fieldName;
  useEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    // Das Eingabefeld, dessen Regel zuletzt gemeldet hat: nur seine Ereignisse ändern die Meldung
    const gemeldet: { feld: Eingabe | null } = { feld: null };
    const onInvalid = (event: Event) => {
      const control = event.target;
      if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
        gemeldet.feld = control;
        setError(eingabeFehler(control, name.current(element)));
      }
    };
    // Nur die gemeldete Eingabe nimmt die Meldung weg: In einer FieldGroup meldet eine gültige daneben sonst die ganze Gruppe gültig
    const onValid = (event: Event) => {
      if (event.target === gemeldet.feld) setError(null);
    };
    const onInput = (event: Event) => {
      if (event.type === "input" && waehltMitChange(event.target)) return;
      setError((previous) => fehlerNachEreignis(previous, gemeldet.feld, name.current(element)));
    };
    const events = ["input", "change", "focusout"] as const;
    element.addEventListener("invalid", onInvalid, true);
    element.addEventListener(FELD_GUELTIG, onValid, true);
    for (const type of events) element.addEventListener(type, onInput);
    return () => {
      element.removeEventListener("invalid", onInvalid, true);
      element.removeEventListener(FELD_GUELTIG, onValid, true);
      for (const type of events) element.removeEventListener(type, onInput);
    };
  }, [wrapper]);
  return error;
}

/**
 * Der Name über dem Feld ohne Zusatz in Klammern: „Betrag“ statt „Betrag (€)“, „Text“ statt „Text (optional)“; in
 * `FieldGroup` die `legend.field-label`
 */
export const labelName = (element: HTMLElement) =>
  (element.querySelector(":scope > .field-label, :scope > .field-label-row > .field-label")?.textContent ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim() ||
  "Feld";
