import { formatTaxRate, parseEuro } from "@haben/core";
import { createContext, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Icon } from "../../../components/Icon.tsx";
import { kategorienMitKonten, wahlWert } from "../../../components/KategorieMitKonten.ts";
import { SheetGrip } from "../../../components/SheetGrip.tsx";
import { scrollleisteMerken } from "../../../lib/seitensperre.ts";
import { useKeyboardInset } from "../../../lib/use-keyboard-inset.ts";
import { useSwipeToClose } from "../../../lib/use-swipe-to-close.ts";
import { anlageDerPosition } from "./-beleg-anlagen.ts";
import { istAnteil, type PositionState } from "./-beleg-positionen.ts";
import { mitWaehrung } from "./-beleg-positionen-zellen.tsx";
import { entnahmeVon, nettoSteuer, prozentAnzeige, wieGespeichert } from "./-beleg-privatanteil.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/*
 * Positionen am Handy (#1975, DESIGN.md, Positionen eines Belegs): Jede Position ist ein Knopf mit Kategorie, Beschreibung,
 * Betrag, Satz und Privatanteil; er öffnet ein Blatt von unten mit ihren Feldern. Verschieben geht über das Menü des Griffs.
 * Gebucht, für die Steuerberatung und während die KI ausliest, steht dieselbe Übersicht ohne Knopf da.
 */

/** Wie die Breite in styles.css, bis zu der die Positionen Knöpfe sind und das Blatt von unten kommt */
export const HANDY_MEDIA = "(max-width: 640px)";

const abonniere = (melde: () => void) => {
  const media = window.matchMedia(HANDY_MEDIA);
  media.addEventListener("change", melde);
  return () => media.removeEventListener("change", melde);
};

/** Handybreite; auf dem Server breit, nach dem Hydrieren stimmt es */
export const useHandy = () =>
  useSyncExternalStore(
    abonniere,
    () => window.matchMedia(HANDY_MEDIA).matches,
    () => false,
  );

/** Handybreite jetzt, für Fokus nach einer Aktion */
export const istHandy = () => window.matchMedia(HANDY_MEDIA).matches;

/**
 * Das Blatt der Positionen für Aktionen außerhalb der Liste: `zeigen` bringt eine Position in den Blick, bevor ihr Feld den
 * Fokus bekommt; am Handy öffnet es sofort ihr Blatt, damit das Feld im Dokument steht, breit tut es nichts. `schliessen`
 * schließt es, etwa wenn die Position entfernt wird
 */
export type PositionBlattSteuerung = { zeigen: (key: number) => void; schliessen: () => void };
export const PositionBlattKontext = createContext<PositionBlattSteuerung>({ zeigen: () => {}, schliessen: () => {} });
export const usePositionBlatt = () => useContext(PositionBlattKontext);

/** Was eine Position und ihr Privatanteil in der Übersicht zeigen; Texte wie im Formular */
export function knopfInhalt(f: DocumentFormState, data: Detail, p: PositionState, anteil: PositionState | undefined) {
  const basis = f.reverseCharge ? "netto" : f.basis;
  const kategorien = kategorienMitKonten(data.entnahme ? [...data.categories, data.entnahme] : data.categories, data.ownAccounts, p.ownAccountId);
  const kategorie = kategorien.find((c) => c.value === wahlWert(p.category, p.ownAccountId))?.label ?? null;
  const summe = p.betrag.trim() === "" ? null : nettoSteuer(p, basis);
  const geltend = (x: PositionState) => f.geltendePositionen.find((g) => g.key === x.key) ?? x;
  const privat = anteil ? entnahmeVon(f.geltendePositionen, anteil, basis) : null;
  // Ein eingegebener Betrag steht wie in seinem Feld; neu gerechnet wiche er in Fremdwährung ohne eigene Steuer ab
  const eingegeben = anteil?.privatBetrag ? parseEuro(anteil.privatBetrag.trim()) : null;
  const prozent = anteil ? prozentAnzeige(wieGespeichert(geltend(p), privat, f.gespeicherteSteuer), geltend(anteil), basis, f.foreign).text : "";
  const kostId = p.kost1Id || p.kost2Id;
  const kost = kostId ? (data.kostenstellen.find((k) => k.id === kostId)?.name ?? null) : null;
  return {
    kategorie,
    beschreibung: p.description.trim(),
    betrag: summe ? mitWaehrung(f, basis === "brutto" ? summe.net + summe.tax : summe.net) : null,
    satz: formatTaxRate(p.taxRate),
    kost,
    // Bei mehreren Anlagegütern (#1469), zu welchem die Position gehört
    anlagegut: f.category === "anlage" && f.anlagen.length > 1 ? `Anlagegut ${f.anlagen.indexOf(anlageDerPosition(p, f.anlagen)!) + 1}` : null,
    privat: anteil ? `davon privat${anteil.flaeche ? " nach Fläche" : ""}${prozent ? ` ${prozent} %` : ""}` : null,
    privatBetrag: eingegeben !== null ? mitWaehrung(f, eingegeben) : privat ? mitWaehrung(f, basis === "brutto" ? privat.net + privat.tax : privat.net) : null,
  };
}

/** Meldungen der Felder einer Position und ihres Privatanteils, die gerade zu sehen sind */
export function blockFehler(f: DocumentFormState, p: PositionState, anteil: PositionState | undefined): string[] {
  const ids = [`position-kategorie-${p.key}`, `position-betrag-${p.key}`, `position-satz-${p.key}`];
  if (anteil) ids.push(`position-privat-${anteil.key}`, `position-privat-betrag-${anteil.key}`);
  return [...new Set(ids.map((id) => f.error(id)).filter((e): e is string => Boolean(e)))];
}

/** Die Zeilen der Übersicht: links Kategorie, Beschreibung und Privatanteil, rechts Betrag, Satz und Entnahme */
function Inhalt({ inhalt, betragKopf }: { inhalt: ReturnType<typeof knopfInhalt>; betragKopf: string }) {
  // Wie der Name des Felds im Blatt: „Privat brutto“, „Privat netto“
  const privatKopf = `Privat ${betragKopf.charAt(0).toLowerCase()}${betragKopf.slice(1)}`;
  return (
    <>
      <span className={inhalt.kategorie ? "knopf-kategorie" : "knopf-kategorie muted"}>{inhalt.kategorie ?? "Ohne Kategorie"}</span>
      <span className={inhalt.betrag ? "knopf-betrag" : "knopf-betrag muted"}>
        <span className="visually-hidden">{betragKopf} </span>
        {inhalt.betrag ?? "kein Betrag"}
      </span>
      {(inhalt.beschreibung || inhalt.kost || inhalt.anlagegut) && (
        <span className="knopf-text small muted">{[inhalt.beschreibung, inhalt.kost, inhalt.anlagegut].filter(Boolean).join(", ")}</span>
      )}
      <span className="knopf-satz small muted">{inhalt.satz}</span>
      {inhalt.privat && (
        <>
          <span className="knopf-text small muted">{inhalt.privat}</span>
          <span className="knopf-satz small muted">
            <span className="visually-hidden">{privatKopf} </span>
            {inhalt.privatBetrag}
          </span>
        </>
      )}
    </>
  );
}

/**
 * Eine Position als Knopf mit `›`; Meldungen ihrer Felder stehen darunter und machen den Knopf ungültig, damit „Buchen“ hier
 * hinspringt (useSubmitCheck). Ohne `oeffnen` (gebucht, KI liest aus) dieselbe Übersicht ohne Knopf.
 */
export function PositionKnopf({
  f,
  data,
  p,
  nummer,
  betragKopf,
  griff,
  oeffnen,
}: {
  f: DocumentFormState;
  data: Detail;
  p: PositionState;
  nummer: number;
  betragKopf: string;
  griff: ReactNode;
  oeffnen: (() => void) | null;
}) {
  const anteil = f.positionen.find((x) => istAnteil(x) && x.parentKey === p.key);
  const inhalt = knopfInhalt(f, data, p, anteil);
  const fehler = blockFehler(f, p, anteil);
  const fehlerId = `position-knopf-fehler-${p.key}`;
  return (
    <>
      <div className="position-knopf-zeile">
        {griff && <div className="position-griff">{griff}</div>}
        {oeffnen ? (
          <button
            type="button"
            className="position-knopf"
            data-position-knopf={p.key}
            aria-haspopup="dialog"
            aria-invalid={fehler.length > 0 ? true : undefined}
            aria-describedby={fehler.length > 0 ? fehlerId : undefined}
            onClick={oeffnen}
          >
            <span className="visually-hidden">Position {nummer}: </span>
            <span className="knopf-inhalt">
              <Inhalt inhalt={inhalt} betragKopf={betragKopf} />
            </span>
            <Icon name="chevron-right" size={16} />
          </button>
        ) : (
          // Ohne Knopf, aber genauso gegliedert; die Nummer liest der Screenreader wie im Knopf mit
          <div className="position-knopf" role="group" aria-label={`Position ${nummer}`}>
            <span className="knopf-inhalt">
              <Inhalt inhalt={inhalt} betragKopf={betragKopf} />
            </span>
          </div>
        )}
      </div>
      {fehler.length > 0 && (
        <div className="position-meldungen" id={fehlerId}>
          {fehler.map((text) => (
            <span key={text} className="field-error">
              {text}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * Blatt von unten mit den Feldern einer Position (DESIGN.md, Blätter am Handy): Kopf und „Fertig“ stehen, die Felder
 * dazwischen rollen. Es liegt im Formular, damit seine Felder dazugehören und mit ihm gesperrt sind. Esc, Wischen, ein Tipp
 * daneben und „Fertig“ schließen es; der Fokus geht dann an den Knopf der Position zurück, sonst an „Position hinzufügen“.
 */
export function PositionBlatt({
  nummer,
  positionKey,
  schliessen,
  children,
}: {
  nummer: number;
  positionKey: number;
  schliessen: () => void;
  children: ReactNode;
}) {
  const titelId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const swipe = useSwipeToClose(dialog, schliessen, HANDY_MEDIA);
  useKeyboardInset(dialog);

  // Vor dem Zeichnen offen: Wer die Position eben angelegt hat, setzt den Fokus gleich danach in ihr Feld
  useLayoutEffect(() => {
    const blatt = dialog.current;
    if (!blatt) return;
    scrollleisteMerken();
    blatt.showModal();
    // Eine gerade angelegte Position setzt den Fokus selbst in ihr Feld; sonst der Titel, damit am Handy nicht gleich die
    // Tastatur aufspringt (WAI-ARIA APG, Dialog: statisches Element am Anfang)
    if (!blatt.contains(document.activeElement)) blatt.querySelector<HTMLElement>("h2")?.focus();
  }, []);
  useEffect(
    () => () => {
      const knopf = document.querySelector<HTMLElement>(`[data-position-knopf="${positionKey}"]`) ?? document.querySelector<HTMLElement>(".positionen-neu");
      // Erst nach dem Entfernen aus dem Dokument; sonst bliebe der Fokus im verschwindenden Blatt
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || !document.activeElement?.isConnected) knopf?.focus();
      });
    },
    [positionKey],
  );
  // Breiter als ein Handy (Drehen, größeres Fenster) stehen die Felder wieder in der Liste
  useEffect(() => {
    const media = window.matchMedia(HANDY_MEDIA);
    const weg = () => !media.matches && schliessen();
    media.addEventListener("change", weg);
    return () => media.removeEventListener("change", weg);
  }, [schliessen]);

  return (
    <dialog
      ref={dialog}
      className="position-blatt"
      aria-labelledby={titelId}
      onCancel={(event) => {
        event.preventDefault();
        schliessen();
      }}
      onClick={(event) => {
        // Tipp daneben wie bei der Auswahl: Die abgedunkelte Fläche trifft den Dialog selbst, nie seinen Inhalt
        if (event.target === event.currentTarget) schliessen();
      }}
    >
      <SheetGrip {...swipe} />
      <h2 id={titelId} tabIndex={-1} {...swipe}>
        Position {nummer}
      </h2>
      <div className="position-blatt-inhalt">{children}</div>
      <div className="position-blatt-knoepfe">
        <button type="button" className="btn btn-primary" onClick={schliessen}>
          Fertig
        </button>
      </div>
    </dialog>
  );
}
