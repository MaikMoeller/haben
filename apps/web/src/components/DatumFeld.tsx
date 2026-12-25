import { germanDay } from "@haben/core";
import { type FocusEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { formatDateInput, inputError, parseDateInput, shortDateInput } from "../lib/date-input.ts";
import { useTopLayer } from "../lib/use-top-layer.ts";
import { FieldEnd, FieldIcon, fieldEndStyle } from "./FieldEnd.tsx";
import { Icon } from "./Icon.tsx";
import { Kalender } from "./DatumKalender.tsx";
import { fieldNameOf, OptionSheet, useSheet } from "./OptionSheet.tsx";

type FeldEigenschaften = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "defaultValue" | "type" | "min" | "max"> & {
  /** Geordnetes Datum (JJJJ-MM-TT); ohne die Eigenschaft ist das Feld unkontrolliert (defaultValue) */
  value?: string;
  defaultValue?: string;
  /** Der neue Wert; nach dem Leeren "" */
  onChange?: (wert: string) => void;
  /** Meldet auch während des Tippens, ob der Text einen Fehler hat */
  onUngueltig?: (ungueltig: boolean) => void;
  /**
   * Grenzen als JJJJ-MM-TT: Tage davor bzw. danach sind im Kalender gesperrt, ein getippter meldet sich beim Verlassen am
   * Feld; prüfen muss das Formular trotzdem (`datumFehler`), denn ein Wert kann auch ungetippt außerhalb liegen
   */
  min?: string;
  max?: string;
};

/**
 * Eingabefeld für ein Datum (JJJJ-MM-TT), als Kind von `Field` oder mit eigenem `aria-label`, im Aussehen von Haben statt
 * `<input type="date">`: Das zeigt jeder Browser anders, in der Sprache des Systems, und Chrome unter Android hält rechts
 * Platz für einen Pfeil frei, den `appearance: none` nur ausblendet, sodass ein schmales Feld das Datum abschneidet.
 *
 * Ein Textfeld mit TT.MM.JJJJ („3.11.2026“ und „03112026“ gehen auch), rechts darin der Knopf „Kalender öffnen“ nach
 * WAI-ARIA APG „Date Picker Dialog“: am Desktop ein Popover am Feld (`useTopLayer` wie die Auswahllisten), am Handy ein
 * Blatt von unten (`OptionSheet`). Gilt ein getippter Text als Datum, übernimmt das Feld ihn sofort, auch „1.7.26“. Nur ein
 * kurzes Jahr, mit dem ein volles anfangen kann („1.7.20“), gilt erst beim Verlassen oder mit Enter. Ist er beim Verlassen
 * kein Tag oder liegt der Tag außerhalb von `min` und `max`, bleibt der Text stehen, und das Feld meldet den Fehler selbst:
 * Text darunter, `aria-invalid` und `setCustomValidity`, damit `useSubmitCheck` (und ohne `noValidate` der Browser) das
 * Absenden aufhält. Mit `name` geht der Wert in einem versteckten Feld mit dem Formular.
 *
 * Solange ein Wert steht, zeigt es ein × zum Leeren (#2472). Pflicht-, gesperrte und schreibgeschützte Felder bleiben
 * ohne das ×.
 */
export function DatumFeld({
  value,
  defaultValue,
  onChange,
  onUngueltig,
  required,
  disabled,
  readOnly,
  name,
  min,
  max,
  style,
  placeholder = "TT.MM.JJJJ",
  ...feld
}: FeldEigenschaften) {
  const eingabeRef = useRef<HTMLInputElement>(null);
  const tagRef = useRef<HTMLButtonElement>(null);
  const wurzelRef = useRef<HTMLDivElement>(null);
  /** Stand eines unkontrollierten Felds, bis dahin zählt defaultValue */
  const [stand, setStand] = useState<string | null>(null);
  const [offen, setOffen] = useState(false);
  const blatt = useSheet();
  const kalenderId = useId();
  const kontrolliert = value !== undefined;
  const wert = kontrolliert ? value : (stand ?? defaultValue ?? "");
  const leerbar = !required && !disabled && !readOnly;
  const icons: ReactNode[] = leerbar && wert ? [<FieldIcon key="leeren" label="Datum leeren" icon="close" onClick={leeren} />] : [];
  // Liest das Dokument: nur bei offenem Kalender, nie auf dem Server
  const kalenderName = offen ? fieldNameOf(feld.id, feld["aria-label"]) || "Datum" : "";
  const eingabe = useEigenerFehler(eingabeRef, wert, min, max, feld["aria-invalid"], onUngueltig);

  useBeimZuruecksetzen(eingabeRef, () => {
    setStand(null);
    eingabe.verwerfen();
  });
  useSchliesstDaneben(wurzelRef, offen && !blatt, () => setOffen(false));

  function setze(neu: string) {
    setStand(neu);
    onChange?.(neu);
  }

  /** Das Feld ist fertig (Verlassen, Enter): Jedes Datum mit zweistelligem Jahr gilt jetzt und steht ausgeschrieben da */
  function kurzesUebernehmen() {
    if (eingabe.kurz === null) return;
    eingabe.setEntwurf(null);
    if (eingabe.kurz !== wert) setze(eingabe.kurz);
  }

  /** Ein Wert aus Kalender oder × ersetzt, was getippt war, samt Fehler */
  function waehle(neu: string) {
    eingabe.verwerfen();
    setze(neu);
  }

  function leeren() {
    waehle("");
    eingabeRef.current?.focus();
  }

  function schliessen(fokusZurueck: boolean) {
    setOffen(false);
    if (fokusZurueck) eingabeRef.current?.focus();
  }

  return (
    <>
      <div
        ref={wurzelRef}
        className="datumfeld"
        // Platz für × und Kalender: --field-icons zählt beide
        style={{ ...fieldEndStyle([...icons, "kalender"]), ...style }}
        {...kalenderSchliessen(wurzelRef, offen && !blatt, offen, schliessen)}
      >
        {name && <input type="hidden" name={name} value={wert} />}
        <DatumText
          {...feld}
          aria-invalid={eingabe.fehler ? true : feld["aria-invalid"]}
          aria-describedby={[eingabe.fehler ? eingabe.fehlerId : undefined, feld["aria-describedby"]].filter(Boolean).join(" ") || undefined}
          eingabeRef={eingabeRef}
          wert={wert}
          entwurf={eingabe.entwurf}
          setEntwurf={eingabe.setEntwurf}
          kurzesUebernehmen={kurzesUebernehmen}
          verlassen={eingabe.verlassen}
          onInvalid={(event) => {
            // Abgeschickt, ohne das Feld zu verlassen: „1.7.20“ sperrt noch, der nächste Versuch geht durch
            kurzesUebernehmen();
            eingabe.verlassen();
            feld.onInvalid?.(event);
          }}
          setze={setze}
          placeholder={placeholder}
          required={required}
          disabled={disabled}
          readOnly={readOnly}
          oeffnen={() => setOffen(true)}
        />
        <FieldEnd
          icons={[
            ...icons,
            <KalenderKnopf key="kalender" offen={offen} kalenderId={kalenderId} gesperrt={disabled || readOnly} umschalten={() => setOffen(!offen)} />,
          ]}
        />
        {offen && (
          <KalenderRahmen blatt={blatt} id={kalenderId} name={kalenderName} tagRef={tagRef} eingabeRef={eingabeRef} schliessen={() => setOffen(false)}>
            <Kalender
              wert={wert}
              entwurf={eingabe.entwurf}
              min={min}
              max={max}
              tagRef={tagRef}
              waehle={(tag) => {
                waehle(tag);
                schliessen(true);
              }}
            />
          </KalenderRahmen>
        )}
      </div>
      {eingabe.fehler && (
        <span id={eingabe.fehlerId} className="field-error">
          {eingabe.fehler}
        </span>
      )}
    </>
  );
}

/**
 * Esc und Tab hinaus schließen den Kalender. Esc schließt nur ihn, nicht den Dialog, in dem das Feld steht; das Blatt
 * schließt dabei über sein cancel-Ereignis, das preventDefault verhindern würde. Tab aus dem Popover hinaus schließt es
 * wie die Monatsauswahl.
 */
function kalenderSchliessen(wurzelRef: RefObject<HTMLDivElement | null>, popover: boolean, offen: boolean, schliessen: (fokusZurueck: boolean) => void) {
  return {
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !offen) return;
      event.stopPropagation();
      if (!popover) return;
      event.preventDefault();
      schliessen(true);
    },
    onBlur: (event: FocusEvent) => {
      const ziel = event.relatedTarget as Node | null;
      if (popover && ziel && !wurzelRef.current?.contains(ziel)) schliessen(false);
    },
  };
}

/** Der Knopf rechts im Feld, der den Kalender öffnet und schließt */
function KalenderKnopf({ offen, kalenderId, gesperrt, umschalten }: { offen: boolean; kalenderId: string; gesperrt?: boolean; umschalten: () => void }) {
  return (
    <button
      type="button"
      className="field-icon datumfeld-kalender"
      aria-label="Kalender öffnen"
      aria-haspopup="dialog"
      aria-expanded={offen}
      aria-controls={offen ? kalenderId : undefined}
      disabled={gesperrt}
      onClick={umschalten}
    >
      <Icon name="calendar" size={16} />
    </button>
  );
}

/**
 * Getippter Text und der Fehler, den das Feld selbst meldet (`inputError`): zu sehen erst nach dem Verlassen oder beim
 * Absenden (Ereignis `invalid`), nicht schon beim Tippen; als `setCustomValidity` aber schon während des Tippens, damit das
 * Formular nicht mit dem Wert davor absendet. Die Grenzen meldet ein
 * Formular nach dem Absenden selbst (`aria-invalid` von `Field`), dann nicht doppelt.
 */
function useEigenerFehler(
  eingabeRef: RefObject<HTMLInputElement | null>,
  wert: string,
  min: string | undefined,
  max: string | undefined,
  formularMeldet: InputHTMLAttributes<HTMLInputElement>["aria-invalid"],
  onUngueltig?: (ungueltig: boolean) => void,
) {
  /** Getippter Text, solange das Feld ihn hat oder er kein Datum ist */
  const [entwurf, setEntwurf] = useState<string | null>(null);
  /** Seit dem letzten Wert aus Kalender, × oder reset getippt */
  const [getippt, setGetippt] = useState(false);
  const [zeigen, setZeigen] = useState(false);
  const fehlerId = useId();
  const heute = germanDay(new Date());
  const kurz = entwurf === null ? null : shortDateInput(entwurf, heute);
  // „1.7.20“ hält als Entwurf das Absenden noch auf, ist aber kein Fehler zum Zeigen
  const eigener = getippt ? inputError(entwurf, wert, min, max, heute) : null;
  const fehler = zeigen && eigener && kurz === null && (entwurf !== null || !formularMeldet || formularMeldet === "false") ? eigener : null;

  // Hält das Absenden schon vor dem Verlassen auf: Enter im Feld schickt ab, ohne es zu verlassen
  useEffect(() => {
    eingabeRef.current?.setCustomValidity(eigener ?? "");
    onUngueltig?.(eigener !== null);
  }, [eingabeRef, eigener, onUngueltig]);

  return {
    entwurf,
    setEntwurf: (text: string | null) => {
      setEntwurf(text);
      setGetippt(true);
    },
    /** Der getippte Text als Datum, wenn sein Jahr zweistellig ist, sonst null */
    kurz,
    fehler,
    fehlerId,
    /**
     * Beim Verlassen und beim Absenden (invalid) den Fehler zeigen, wenn getippt wurde. Geht der Fokus an den Knopf, der das Formular abschickt,
     * erst beim Absenden: Die Meldung unter dem Feld schöbe den Knopf sonst zwischen Drücken und Loslassen weg, und der
     * Klick ginge ins Leere.
     */
    verlassen: (ziel?: EventTarget | null) => {
      const form = eingabeRef.current?.form;
      if (!getippt || (form && ziel instanceof HTMLButtonElement && ziel.type === "submit" && ziel.form === form)) return;
      setZeigen(true);
    },
    /** Ein Wert aus Kalender, × oder reset ersetzt den Text samt Fehler */
    verwerfen: () => {
      setEntwurf(null);
      setGetippt(false);
      setZeigen(false);
    },
  };
}

/** form.reset() setzt das Feld zurück, ohne ein Ereignis am Feld auszulösen: Dann zählt wieder defaultValue */
function useBeimZuruecksetzen(eingabeRef: RefObject<HTMLInputElement | null>, zuruecksetzen: () => void) {
  const aufruf = useRef(zuruecksetzen);
  aufruf.current = zuruecksetzen;
  useEffect(() => {
    const formular = eingabeRef.current?.form;
    const beimReset = () => aufruf.current();
    formular?.addEventListener("reset", beimReset);
    return () => formular?.removeEventListener("reset", beimReset);
  }, [eingabeRef]);
}

/** Ein Klick daneben schließt den Kalender am Desktop; das Blatt schließt mit einem Tipp auf die Abdunklung selbst */
function useSchliesstDaneben(wurzelRef: RefObject<HTMLElement | null>, aktiv: boolean, schliessen: () => void) {
  const aufruf = useRef(schliessen);
  aufruf.current = schliessen;
  useEffect(() => {
    if (!aktiv) return;
    const beimZeigen = (event: PointerEvent) => {
      if (!wurzelRef.current?.contains(event.target as Node)) aufruf.current();
    };
    document.addEventListener("pointerdown", beimZeigen);
    return () => document.removeEventListener("pointerdown", beimZeigen);
  }, [aktiv, wurzelRef]);
}

/**
 * Das Textfeld: zeigt den Wert als TT.MM.JJJJ, solange nicht getippt wird. Gilt der getippte Text als Datum, übernimmt es
 * ihn sofort; beim Verlassen zeigt es wieder den Wert, ein unlesbarer Text bleibt stehen. Alt+Pfeil runter öffnet den Kalender
 */
function DatumText({
  eingabeRef,
  wert,
  entwurf,
  setEntwurf,
  kurzesUebernehmen,
  verlassen,
  setze,
  oeffnen,
  ...feld
}: InputHTMLAttributes<HTMLInputElement> & {
  eingabeRef: RefObject<HTMLInputElement | null>;
  wert: string;
  entwurf: string | null;
  setEntwurf: (text: string | null) => void;
  kurzesUebernehmen: () => void;
  verlassen: (ziel: EventTarget | null) => void;
  setze: (wert: string) => void;
  oeffnen: () => void;
}) {
  return (
    <input
      {...feld}
      ref={eingabeRef}
      type="text"
      // Ziffern mit Trennzeichen; am Handy ohne Buchstaben
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      value={entwurf ?? formatDateInput(wert)}
      onChange={(event) => {
        const text = event.target.value;
        setEntwurf(text);
        const gelesen = parseDateInput(text, germanDay(new Date()));
        if (gelesen !== null && gelesen !== wert) setze(gelesen);
      }}
      onBlur={(event) => {
        // Beim Wechsel ins andere Fenster behält das Feld den Fokus der Seite: Es ist nicht fertig, „1.7.20“ kann noch 2026 werden
        if (document.activeElement === event.currentTarget) return;
        kurzesUebernehmen();
        verlassen(event.relatedTarget);
        if (entwurf !== null && parseDateInput(entwurf, germanDay(new Date())) !== null) setEntwurf(null);
      }}
      onKeyDown={(event) => {
        // Vor dem Absenden: Enter schickt das Formular ab, ohne das Feld zu verlassen
        if (event.key === "Enter") kurzesUebernehmen();
        if (event.key === "ArrowDown" && event.altKey && !feld.disabled && !feld.readOnly) {
          event.preventDefault();
          oeffnen();
        }
      }}
    />
  );
}

/** Am Handy ein Blatt von unten, sonst ein Popover am Feld */
function KalenderRahmen({
  blatt,
  id,
  name,
  tagRef,
  eingabeRef,
  schliessen,
  children,
}: {
  blatt: boolean;
  id: string;
  name: string;
  tagRef: RefObject<HTMLButtonElement | null>;
  eingabeRef: RefObject<HTMLInputElement | null>;
  schliessen: () => void;
  children: ReactNode;
}) {
  return blatt ? (
    <OptionSheet id={id} title={name} initialFocus={tagRef} returnFocus={eingabeRef} onClose={schliessen}>
      <div className="option-sheet-content">{children}</div>
    </OptionSheet>
  ) : (
    <KalenderPopover id={id} label={`${name} wählen`} schliessen={schliessen}>
      {children}
    </KalenderPopover>
  );
}

/** Der Kalender am Desktop: Popover in der obersten Ebene am Feld; ist das Feld aus dem Bild gerollt, schließt er */
function KalenderPopover({ id, label, schliessen, children }: { id: string; label: string; schliessen: () => void; children: ReactNode }) {
  const ref = useTopLayer(schliessen);
  return (
    <div ref={ref} id={id} popover="manual" role="dialog" aria-label={label} className="combobox-popup datumfeld-popup">
      {children}
    </div>
  );
}
