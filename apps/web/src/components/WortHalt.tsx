import type { PageText, Word } from "@speicherstadt/pdf/text-layer";
import type { PdfViewer } from "@speicherstadt/pdf/viewer";
import { type CSSProperties, type FocusEvent, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { betrete, istPfeil, naechsterOrt, type Pfeil, vorwaerts, type Wortort, type Wortzeilen, wortzeilen } from "../lib/belegwoerter.ts";
import { WORT_GRUPPE } from "../lib/tastenkuerzel.ts";
import { useTastenkuerzel } from "../lib/use-tastenkuerzel.ts";
import type { WortKlick } from "./Belegansicht.tsx";
import { useFundstellen } from "./Fundstellen.tsx";

/*
 * Ein Wort des Belegs mit der Tastatur wählen (#2289): ein einziger Halt mit Tab für alle Wörter, damit der Weg zum
 * Formular kurz bleibt. Die Pfeiltasten gehen von Wort zu Wort, auch auf die nächste Seite, Enter übernimmt es wie ein
 * Klick. Der Halt liegt in Habens Ebene über der Seite wie die Fundstellen, die Textebene des Viewers bleibt, wie sie ist.
 */

/** Wo der Halt steht */
interface Halt {
  seite: number;
  blatt: PageText;
  zeilen: Wortzeilen;
  ort: Wortort;
}

/** Eine Seite mit ihren Zeilen; null ohne Wörter: ein Scan, oder der Text ließ sich nicht holen */
async function leseSeite(text: (seite: number) => Promise<PageText>, seite: number): Promise<Omit<Halt, "ort"> | null> {
  const blatt = await text(seite);
  const zeilen = wortzeilen(blatt);
  return zeilen.length > 0 ? { seite, blatt, zeilen } : null;
}

/** Mit Zusatztaste gehört die Taste dem Browser, etwa `Alt+←` für Zurück */
const mitZusatztaste = (event: KeyboardEvent) => event.shiftKey || event.ctrlKey || event.metaKey || event.altKey;

const AUF_DER_SEITE = ".wort-ebene, .fund-ebene";
/** Ob der Fokus auf einem Wort oder der Nummer einer Fundstelle steht: Rollt die Ansicht dorthin, bleibt der Halt, wo er ist */
const fokusAufSeite = () => Boolean(document.activeElement?.closest(AUF_DER_SEITE));

/** Das erste Wort der gezeigten Seite; ist nach dem Laden schon eine andere gezeigt, das Wort dort */
async function erstesWort(text: (seite: number) => Promise<PageText>, gezeigt: RefObject<number>): Promise<Halt | null> {
  const seite = gezeigt.current;
  const da = await leseSeite(text, seite);
  if (seite !== gezeigt.current) return gezeigt.current > 0 ? erstesWort(text, gezeigt) : null;
  return da && { ...da, ort: { zeile: 0, wort: 0 } };
}

/** Der Halt zieht auf die gezeigte Seite, außer der Fokus steht inzwischen auf ihr */
async function folge(text: (seite: number) => Promise<PageText>, gezeigt: RefObject<number>, setHalt: (halt: Halt | null) => void) {
  const neu = await erstesWort(text, gezeigt);
  if (!fokusAufSeite()) setHalt(neu);
}

/** Ob vom Wort in der Ansicht noch etwas zu sehen ist */
function zuSehen(wort: Element): boolean {
  const [lage, ansicht] = [wort.getBoundingClientRect(), wort.closest(".beleg-ansicht-flaeche")!.getBoundingClientRect()];
  return lage.bottom > ansicht.top && lage.top < ansicht.bottom;
}

/** Der Halt und der Weg mit den Pfeilen. Ohne `text` (gesperrter Beleg, Bild) gibt es keinen */
export function useWortHalt(viewer: PdfViewer | null, text: ((seite: number) => Promise<PageText>) | null) {
  const [halt, setHalt] = useState<Halt | null>(null);
  const knopf = useRef<HTMLButtonElement>(null);
  const folgen = useRef(false);
  const gezeigt = useRef(0);
  const wartet = useRef(false);

  // Der Halt steht auf der gezeigten Seite, bis der Fokus auf ihr steht: Dann führen ihn nur die Pfeile
  useEffect(() => {
    if (!viewer || !text) return;
    const ab = viewer.subscribe(({ page, pages }) => {
      if (pages === 0 || page === gezeigt.current) return;
      gezeigt.current = page;
      if (!fokusAufSeite()) void folge(text, gezeigt, setHalt);
    });
    return () => {
      gezeigt.current = 0;
      wartet.current = false;
      ab();
      setHalt(null);
    };
  }, [viewer, text]);

  useLayoutEffect(() => {
    if (!halt || !folgen.current) return;
    folgen.current = false;
    knopf.current?.focus();
  }, [halt]);

  /** Der Fokus geht mit, sobald das Wort im Dokument steht */
  function setze(neu: Halt) {
    folgen.current = true;
    setHalt(neu);
  }

  async function gehe(taste: Pfeil) {
    if (!viewer || !text || !halt) return;
    const ort = naechsterOrt(halt.zeilen, halt.ort, taste);
    if (ort) return setze({ ...halt, ort });
    // Am Rand weiter auf der nächsten Seite mit Wörtern. Wer währenddessen weitergeht, wird nicht zurückgeholt
    const start = knopf.current;
    const von = halt.zeilen[halt.ort.zeile]![halt.ort.wort]!;
    const alle = Array.from({ length: viewer.state().pages }, (_, nr) => nr + 1);
    for (const seite of vorwaerts(taste) ? alle.slice(halt.seite) : alle.slice(0, halt.seite - 1).toReversed()) {
      const da = await leseSeite(text, seite);
      if (start === null || start !== document.activeElement) return;
      if (da) return setze({ ...da, ort: betrete(da.zeilen, taste, von) });
    }
  }

  /** Eine andere Seite ist gezeigt, und das Wort ist nicht mehr zu sehen: weitergerollt, während der Fokus darauf stand */
  const zurueck = () => gezeigt.current > 0 && halt?.seite !== gezeigt.current && !(knopf.current && zuSehen(knopf.current));

  /** Verlässt der Fokus Wort und Nummern, holt der Halt die gezeigte Seite nach; ein Pfeil, der ihn weitersetzt, zählt nicht */
  function holeNach(event: FocusEvent) {
    if (text && !folgen.current && !event.relatedTarget?.closest(AUF_DER_SEITE) && zurueck()) void folge(text, gezeigt, setHalt);
  }

  /**
   * Tab aus dem Rollbereich der Seiten (er enthält den Halt) führt gleich auf das Wort, auch wenn der Text der gezeigten
   * Seite noch lädt. Sonst kämen zuerst die Nummern der Fundstellen auf den Seiten davor, und die Ansicht spränge dorthin.
   * Hat die Seite keine Wörter, bleibt der Fokus im Rollbereich
   */
  async function betreteMitTab(event: KeyboardEvent) {
    if (mitZusatztaste(event)) return;
    // Ein Pfeil gleich nach Tab meint das Wort, nicht den nächsten Beleg
    if (wartet.current && istPfeil(event.key)) return event.preventDefault();
    if (event.key !== "Tab") return;
    const start = event.target as Element;
    if (!text || start === knopf.current || !start.contains(knopf.current)) return;
    event.preventDefault();
    if (!zurueck()) return knopf.current?.focus();
    wartet.current = true;
    const neu = await erstesWort(text, gezeigt);
    wartet.current = false;
    if (start !== document.activeElement) return;
    if (neu) setze(neu);
    else setHalt(null);
  }

  return { halt, knopf, gehe, holeNach, betreteMitTab };
}

const prozent = (teil: number, ganzes: number) => `${Math.round((teil / ganzes) * 100_000) / 1000}%`;

/** Lage eines Worts auf dem Blatt. Ragt es über den Rand, zählt nur der Teil darauf: Sonst verschöbe der Fokus das Blatt */
function lageAuf(blatt: PageText, wort: Word): CSSProperties {
  const aufs = (wert: number, ganzes: number) => Math.min(Math.max(wert, 0), ganzes);
  const [links, oben] = [aufs(wort.x, blatt.width), aufs(wort.y, blatt.height)];
  return {
    left: prozent(links, blatt.width),
    top: prozent(oben, blatt.height),
    width: prozent(aufs(wort.x + wort.width, blatt.width) - links, blatt.width),
    height: prozent(aufs(wort.y + wort.height, blatt.height) - oben, blatt.height),
  };
}

/**
 * Das gewählte Wort in der Ebene seiner Seite; zu sehen ist es nur mit Fokus. Für Screenreader eine Liste, von der nur der
 * gewählte Eintrag im Dokument steht: So reichen sie die Pfeiltasten durch und nennen „3 von 40“. `key`: Jedes Wort ist
 * ein neuer Knopf, sein Name wird mit dem Fokus vorgelesen. Der Zeiger geht hindurch, ein Klick trifft wie sonst die Textebene
 */
export function WortHalt({
  halt,
  knopf,
  gehe,
  onWort,
}: {
  halt: Halt;
  knopf: RefObject<HTMLButtonElement | null>;
  gehe: (taste: Pfeil) => void;
  onWort: WortKlick;
}) {
  useTastenkuerzel(WORT_GRUPPE, {});
  const fundstellen = useFundstellen();
  const { seite, blatt, zeilen, ort } = halt;
  const wort = zeilen[ort.zeile]![ort.wort]!;
  const davor = zeilen.slice(0, ort.zeile).reduce((summe, zeile) => summe + zeile.length, 0);
  return (
    <div className="wort-ebene" role="listbox" aria-label={`Wort übernehmen, Seite ${seite}`}>
      <button
        key={`${ort.zeile}:${ort.wort}`}
        ref={knopf}
        type="button"
        role="option"
        className="wort-halt"
        style={lageAuf(blatt, wort)}
        aria-label={wort.text}
        aria-selected
        aria-posinset={davor + ort.wort + 1}
        aria-setsize={zeilen.reduce((summe, zeile) => summe + zeile.length, 0)}
        // Wie ein Fokus auf einem Feld ohne Fundstelle: Hervorgehoben ist nur das gewählte Wort
        onFocus={() => fundstellen?.waehlen(null)}
        onClick={() => onWort(wort, seite)}
        onKeyDown={(event) => {
          if (!istPfeil(event.key) || mitZusatztaste(event)) return;
          // Auch am ersten und letzten Wort: Sonst wechselten Pfeil links und rechts dort den Beleg
          event.preventDefault();
          void gehe(event.key);
        }}
      />
    </div>
  );
}
