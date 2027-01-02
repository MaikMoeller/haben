import { createContext, type ReactNode, type RefObject, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { fokusZurueck } from "../lib/fokus-zurueck.ts";
import { scrollleisteMerken } from "../lib/seitensperre.ts";
import { useKeyboardInset } from "../lib/use-keyboard-inset.ts";
import { useSwipeToClose } from "../lib/use-swipe-to-close.ts";
import { SheetGrip } from "./SheetGrip.tsx";

/** Bis zu dieser Breite ist die aufgeklappte Liste ein Blatt von unten, wie der ConfirmDialog (styles.css) */
export const SHEET_MEDIA = "(max-width: 640px)";

const subscribe = (notify: () => void) => {
  const media = window.matchMedia(SHEET_MEDIA);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

/** Ob Auswahl und Combobox ihre Liste als Blatt zeigen; auf dem Server und vor dem Laden nie */
export function useSheet(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(SHEET_MEDIA).matches,
    () => false,
  );
}

/** Steht eine Optionsliste in einem Blatt, misst sie keine Lage am Feld */
export const InSheet = createContext(false);

/**
 * Name des Felds für Titel und Liste: `label`, sonst der Text des `<label>` aus `Field` (id `<id>-label`). Nur im Browser
 * und nur bei offener Liste aufrufen, denn er liest das Dokument.
 */
export function fieldNameOf(id: string | undefined, label: string | undefined): string {
  return label ?? (id ? (document.getElementById(`${id}-label`)?.textContent ?? "") : "");
}

/**
 * Die Liste am Handy: ein modaler `<dialog>` von unten mit Griff, dem Feldnamen als Titel, darunter `header` (das Suchfeld
 * der Combobox) und die `OptionList` als `children`; ihre Aktionen stehen unten fest, nur die Einträge rollen. Eigener
 * Inhalt (Farbschema: Modus und Farbe) steht in `.option-sheet-content`, ein Knopf wie „Fertig“ in `footer`; ohne `footer`
 * steht dort „Schließen“ für Screenreader, sichtbar nur mit Fokus. Das Blatt
 * endet über der Bildschirmtastatur (`visualViewport`), die Seite dahinter rollt nicht mit (styles.css).
 *
 * Schließt mit Tipp daneben, Esc, Wischen an Griff oder Titel und, wo der Browser sie an den Dialog gibt (Chrome unter
 * Android), mit der Zurück-Geste; dann ruft es `onClose`. Steht im DOM im Feld, damit Klick daneben und Blur des
 * Felds es als Teil des Felds sehen; der Top Layer hebt es über die Seite. Beim Öffnen bekommt `initialFocus` den Fokus,
 * beim Schließen `returnFocus` (das Feld).
 */
export function OptionSheet({
  id,
  title,
  name,
  header,
  withSearch = false,
  initialFocus,
  returnFocus,
  onClose,
  footer,
  className,
  children,
}: {
  id: string;
  title: string;
  /** Name des Dialogs; ohne „<title> wählen“ */
  name?: string;
  header?: ReactNode;
  /** Mit Suchfeld so hoch wie der Inhalt, und es schrumpft nicht, während die Treffer wechseln (`useSearchSheetHeight`) */
  withSearch?: boolean;
  initialFocus: RefObject<HTMLElement | null>;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** Unten fest, etwa „Fertig“ für eine Wahl, die offen bleibt (Farbschema) */
  footer?: ReactNode;
  /** `nav-tone` für ein Blatt, das aus der Navigation aufgeht (Farbschema), wie `.nav-flyout`; sonst im Ton der Fläche */
  className?: string;
  /** Die Optionsliste, oder eigener Inhalt in `.option-sheet-content`, der rollt */
  children?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const swipe = useSwipeToClose(dialogRef, onClose, SHEET_MEDIA);

  useLayoutEffect(() => {
    const sheet = dialogRef.current;
    if (!sheet) return;
    scrollleisteMerken();
    sheet.showModal();
    initialFocus.current?.focus({ preventScroll: true });
    const field = returnFocus.current;
    return () => {
      // React räumt auf, bevor es den Dialog entfernt: Solange er modal ist, ist das Feld inert und nähme keinen Fokus
      sheet.close();
      // Das Feld bekommt den Fokus zurück, ohne dass die Seite dorthin springt; sperrt die Wahl es, erst danach
      if (field?.isConnected) fokusZurueck(field, { preventScroll: true });
    };
  }, [initialFocus, returnFocus]);

  useKeyboardInset(dialogRef);
  useSearchSheetHeight(dialogRef, withSearch);

  return (
    <dialog
      ref={dialogRef}
      id={id}
      className={["option-sheet", withSearch && "with-search", className].filter(Boolean).join(" ")}
      // Nicht der Feldname allein: Sonst fände die Suche nach dem Feld (getByLabel) bei offenem Blatt Feld und Blatt, wie bei
      // der Liste („… Einträge“). Der Titel zeigt den Feldnamen
      aria-label={name ?? `${title} wählen`}
      onCancel={(event) => {
        // Esc und die Zurück-Geste: Das Blatt schließt über den Zustand des Felds, nicht von selbst
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // Ein Tipp auf die abgedunkelte Fläche trifft den Dialog selbst, nie seinen Inhalt
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="option-sheet-head">
        <SheetGrip {...swipe} />
        <h2 {...swipe}>{title}</h2>
        {header}
      </div>
      <InSheet.Provider value={true}>{children}</InSheet.Provider>
      {footer != null ? (
        <div className="option-sheet-footer">{footer}</div>
      ) : (
        // Abdunklung und Griff erreicht ein Screenreader nicht, und Safari kennt keine Zurück-Geste: Ohne diesen Knopf
        // verließe man das Blatt dort nur mit einer Wahl. Sichtbar nur mit Fokus, der Entwurf hat keinen Knopf
        <button type="button" className="btn option-sheet-close" onClick={onClose}>
          Schließen
        </button>
      )}
    </dialog>
  );
}

/**
 * Mit Suchfeld ist das Blatt so hoch wie sein Inhalt, höchstens der sichtbare Bereich (styles.css): Bei wenigen Einträgen
 * (Steuersatz) bleibt die Seite darüber zu sehen. Die Höhe wächst mit mehr Treffern, schrumpft aber nicht, solange das Blatt
 * offen ist: Filtern beim Tippen ließe sonst Oberkante und Suchfeld unter dem Finger springen. Gemessen wird nach jedem
 * Zeichnen, vor dem Bild, ohne die Grenzen aus dem CSS (`--sheet-content-height`)
 */
function useSearchSheetHeight(dialogRef: RefObject<HTMLDialogElement | null>, on: boolean) {
  const tallest = useRef(0);
  useLayoutEffect(() => {
    const sheet = dialogRef.current;
    if (!on || !sheet) return;
    // Ohne Grenzen passt die ganze Liste ins Blatt, und der Browser setzt ihren Rollstand auf 0: danach wieder herstellen,
    // sonst sprängen gerollte Treffer an den Anfang (etwa beim Pfeil vom letzten Treffer in die Fußzeile)
    const scrollers = [...sheet.querySelectorAll<HTMLElement>('[role="listbox"], .option-sheet-content')].map((el) => [el, el.scrollTop] as const);
    sheet.style.height = "auto";
    sheet.style.maxHeight = "none";
    const natural = sheet.offsetHeight;
    sheet.style.removeProperty("height");
    sheet.style.removeProperty("max-height");
    for (const [el, top] of scrollers) el.scrollTop = top;
    if (natural <= tallest.current) return;
    tallest.current = natural;
    sheet.style.setProperty("--sheet-content-height", `${natural}px`);
  });
}
