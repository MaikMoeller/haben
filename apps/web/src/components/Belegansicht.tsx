import type { PageText, Word } from "@speicherstadt/pdf/text-layer";
import { createPdfViewer, type PdfViewer, type PdfViewerSource, type ToolbarItem } from "@speicherstadt/pdf/viewer";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ANSICHT_TEXTE, ansichtFehler, ansichtFehlerText, geduldig, seitenInfo } from "../lib/belegansicht.ts";
import { type ArchivSeitenquelle, BILDBREITEN, SEITEN_HOECHSTENS, SUCHE_HOECHSTENS, seitenbildUrl } from "../lib/belegseiten.ts";
import { jedeSeiteEinmal } from "../lib/belegwoerter.ts";
import { SEITENANSICHT_GRUPPE } from "../lib/tastenkuerzel.ts";
import { uebernahmeQuelle } from "../lib/uebernahme-quelle.ts";
import { useTastenkuerzel } from "../lib/use-tastenkuerzel.ts";
import { useWidthStep } from "../lib/use-width-step.ts";
import { getBelegSeiten, getBelegSeitentext, sucheImBeleg } from "../server/functions/belegseiten.ts";
import { FundBoxen, FundListe, FundSchalter, type FundZeigen, useSpaltenAnsicht } from "./Fundstellen.tsx";
import { Icon } from "./Icon.tsx";
import { NewTabLink } from "./NewTabLink.tsx";
import { useWortHalt, WortHalt } from "./WortHalt.tsx";

/** Die Datei beim Übernehmen kommt aus dem Browser (blob:), dort hängt kein Parameter an */
function herunterladen(quelle: Belegquelle, url: string) {
  return quelle.art === "datei" ? { url, filename: quelle.datei.name } : { url: `${url}?download` };
}

/** Woran der Viewer erkennt, dass er neu bauen muss */
function schluesselVon(quelle: Belegquelle): string {
  if (quelle.art === "pdf") return `pdf:${quelle.archiv ?? "beleg"}:${quelle.belegId}`;
  if (quelle.art === "bild") return `bild:${quelle.src}`;
  return `datei:${quelle.datei.name}:${quelle.datei.size}:${quelle.datei.lastModified}`;
}

/** Klick auf ein Wort der Textebene: das Wort mit seiner Lage auf der Seite in Punkt, und die Seite (ab 1) */
export type WortKlick = (wort: Word, seite: number) => void;

/**
 * Was die Ansicht zeigt: die Seiten eines PDF-Belegs (Bilder, Text und Suche vom Server) oder ein Bild als eine Seite. Mit
 * `archiv` ist es eine Datei aus dem Archiv (Altbeleg oder Auftrag) statt aus der Belegablage; Seiten, Text und Suche gibt
 * der Server dann nur der Rolle Inhaber. `datei` ist ein PDF, das noch kein Beleg ist: beim Übernehmen (#3753)
 */
export type Belegquelle =
  | { art: "pdf"; belegId: string; archiv?: ArchivSeitenquelle }
  | { art: "bild"; src: string /** Alternativtext des Bildes */; alt: string }
  | { art: "datei"; datei: File };

type Groesse = { width: number; height: number };

/** Ein Bild als Dokument mit einer Seite: Seine Größe kennt erst der Browser */
async function bildInfo(src: string): Promise<{ pages: number; sizes: Groesse[] }> {
  const bild = new Image();
  bild.src = src;
  try {
    await bild.decode();
  } catch {
    throw ansichtFehler("bild");
  }
  // Ein Bild ohne eigene Größe (manches SVG) steht hochkant wie A4
  const sizes = bild.naturalWidth > 0 && bild.naturalHeight > 0 ? [{ width: bild.naturalWidth, height: bild.naturalHeight }] : [{ width: 595, height: 842 }];
  return { pages: 1, sizes };
}

const KEINE_TREFFER = { hits: [], truncated: false };

/**
 * Woher der Viewer Seiten, Text und Treffer holt. `gemessen` bekommt die Seitenzahl und Größen, sobald sie da sind: für
 * die Fundstellen in Punkt und den Hinweis auf weitere Seiten
 */
function quelleFuer(quelle: Belegquelle, gemessen: (info: { pages: number; sizes: Groesse[] }) => void, ende: AbortSignal, mitSuche: boolean): PdfViewerSource {
  if (quelle.art === "bild") {
    return {
      info: async () => {
        const info = await bildInfo(quelle.src);
        gemessen(info);
        return info;
      },
      imageUrl: () => quelle.src,
      imageWidths: BILDBREITEN.slice(-1),
    };
  }
  if (quelle.art === "datei") return uebernahmeQuelle(quelle.datei, gemessen, ende, mitSuche);
  const { belegId, archiv } = quelle;
  const groessen: Groesse[] = [];
  return {
    info: async () => {
      const info = seitenInfo(await getBelegSeiten({ data: { id: belegId, archiv } }).catch(() => ({ ok: false as const, grund: "stoerung" as const })));
      groessen.splice(0, groessen.length, ...info.sizes);
      gemessen(info);
      return info;
    },
    imageUrl: (seite, breite) => seitenbildUrl(belegId, seite, breite, archiv),
    imageWidths: BILDBREITEN,
    // Eine Seite, die sich nicht lesen lässt, hat keine Wörter; ihr Bild zeigt der Viewer trotzdem
    text: async (seite): Promise<PageText> => {
      const text = await geduldig(() => getBelegSeitentext({ data: { id: belegId, archiv, seite } }), ende);
      return text ?? { ...(groessen[seite - 1] ?? { width: 595, height: 842 }), lines: [], truncated: false };
    },
    // Bei Auslastung fragt sie geduldig erneut; ein unlesbares PDF hat keine Treffer
    ...(mitSuche
      ? {
          search: async (text: string) =>
            text.trim() === ""
              ? KEINE_TREFFER
              : ((await geduldig(() => sucheImBeleg({ data: { id: belegId, archiv, text: text.slice(0, SUCHE_HOECHSTENS) } }), ende)) ?? KEINE_TREFFER),
        }
      : {}),
  };
}

/**
 * Breite der Ansicht in Stufen, gemessen von Haben an `.beleg-ansicht`: breit (über 480 px, das große Blatt hinter
 * „Vergrößern“) mit der ganzen Leiste, schmal (am Handy, im Fenster der Belegliste), eng (bis 360 px, die Spalte von
 * 300 px) mit „Öffnen“ nur als Symbol. Wie dicht die Leiste steht und was hinter „Mehr“ geht, misst der Viewer selbst
 */
const leistenBreite = (px: number) => (px > 480 ? "breit" : px > 360 ? "schmal" : "eng");
type Stufe = ReturnType<typeof leistenBreite>;

/** Rand in Punkt um eine Fundstelle, wenn der Viewer zu ihr rollt: Platz für Kontur und Nummer */
const FUND_RAND_PT = 16;

/** Die Spalte neben dem Formular (PreviewLayout mit `file`), nicht das Blatt hinter „Vergrößern“ */
const imSpalte = (element: Element) => element.closest(".preview-pane-file") !== null;

/** Die Plätze von Auge und „Öffnen“ in der Leiste: Elemente von Haben, in die React rendert */
type Plaetze = { auge: HTMLElement; oeffnen: HTMLElement };

/**
 * Die Teile der Leiste in Habens Reihenfolge (`createToolbar`), das Wichtige vorn: Schmal bleibt die Leiste eine Zeile,
 * was nicht passt, geht vom Ende her hinter „Mehr“. Neben dem Formular wie die alte Leiste: Seite links, rechts Auge,
 * Zoom, Drehen und „Öffnen“. Im großen Blatt dazu die Suche, die den Platz füllt, „Ganze Seite“ und Drucken. Am Handy
 * und im Fenster der Belegliste nach Zoom die Suche (eine Lupe), Drehen, Drucken und „Öffnen“
 */
function leistenTeile(art: Anordnung, { auge, oeffnen }: Plaetze): ToolbarItem[] {
  if (art === "spalte") return ["pages", "spacer", auge, "zoom", "rotate", oeffnen];
  if (art === "breit") return ["pages", "search", auge, "zoom", "fit", "rotate", "print", oeffnen];
  return ["pages", "spacer", auge, "zoom", "search", "rotate", "print", oeffnen];
}

/** Welche Teile die Leiste hat: neben dem Formular immer dieselben, sonst nach der Breite der Ansicht */
type Anordnung = "spalte" | "breit" | "schmal";

/**
 * Die Leiste des Viewers über der Wahl, mit Habens Teilen in `plaetze`. Neu gebaut wird sie nur, wenn sich ihre Teile
 * ändern (im Blatt zwischen breit und schmal), nicht mit jeder Stufe: Neben dem Formular bleibt sie dieselbe, samt Fokus
 * und offenem „Mehr“
 */
function useLeiste(viewer: PdfViewer | null, stufe: Stufe | undefined) {
  const leiste = useRef<HTMLDivElement>(null);
  // Erst im Browser, wie der Viewer selbst: Der Server rendert keine Leiste
  const [plaetze, setPlaetze] = useState<Plaetze | null>(null);
  useEffect(() => {
    const platz = () => Object.assign(document.createElement("span"), { className: "beleg-ansicht-teil" });
    setPlaetze({ auge: platz(), oeffnen: platz() });
  }, []);
  const gebaut = useRef<{ art: Anordnung; leiste: { destroy: () => void } } | null>(null);
  useLayoutEffect(() => {
    const ort = leiste.current;
    if (!viewer || !ort || !plaetze || stufe === undefined) return;
    const art: Anordnung = imSpalte(ort) ? "spalte" : stufe === "breit" ? "breit" : "schmal";
    if (gebaut.current?.art === art) return;
    gebaut.current?.leiste.destroy();
    const neu = viewer.createToolbar(leistenTeile(art, plaetze));
    ort.append(neu.element);
    gebaut.current = { art, leiste: neu };
  }, [viewer, plaetze, stufe]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Mit einem anderen Viewer oder anderen Plätzen geht die alte Leiste
  useLayoutEffect(
    () => () => {
      gebaut.current?.leiste.destroy();
      gebaut.current = null;
    },
    [viewer, plaetze],
  );
  return { leiste, plaetze };
}

/**
 * Der Viewer im Element; lebt so lange wie Beleg und Element. `onWort` darf sich ändern, ohne ihn neu zu bauen. `ebenen`
 * sind die Ebenen des Viewers je Seite (`pageOverlay`), in die die Fundstellen kommen. Seine Leiste baut er nicht selbst
 * (`toolbar: false`), das macht `useLeiste`. `text` ist sein Text je Seite, für den Halt mit der Tastatur
 */
function useViewer(quelle: Belegquelle, datei: string, onWort: WortKlick | undefined) {
  const flaeche = useRef<HTMLDivElement>(null);
  const [ansicht, setAnsicht] = useState<{ viewer: PdfViewer; text: PdfViewerSource["text"] | null } | null>(null);
  const viewer = ansicht?.viewer ?? null;
  const [info, setInfo] = useState<{ pages: number; sizes: Groesse[] } | null>(null);
  const [ebenen, setEbenen] = useState<ReadonlyMap<number, HTMLElement>>(new Map());
  const rueckruf = useRef(onWort);
  rueckruf.current = onWort;
  const schluessel = schluesselVon(quelle);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `schluessel` steht für die Quelle; neu gebaut wird nur für einen anderen Beleg oder eine andere Archivquelle
  useEffect(() => {
    const element = flaeche.current;
    if (!element) return;
    const ende = new AbortController();
    const { text: lesen, ...seiten } = quelleFuer(quelle, setInfo, ende.signal, !imSpalte(element));
    const text = lesen ? jedeSeiteEinmal(lesen) : null;
    // Neben dem Formular keine Suche (die Leiste dort hat keine); Herunterladen steht im Seitenkopf (DESIGN.md), nur die
    // Karte eines Belegs ohne Vorschau (Passwort, beschädigt) bietet die Datei an
    const neu = createPdfViewer(element, {
      source: text ? { ...seiten, text } : seiten,
      labels: quelle.art === "bild" ? { ...ANSICHT_TEXTE, pageImage: () => quelle.alt } : ANSICHT_TEXTE,
      download: herunterladen(quelle, datei),
      maxPages: SEITEN_HOECHSTENS,
      toolbar: false,
      describeError: ansichtFehlerText,
      onError: (fehler) => console.warn("Belegansicht:", fehler),
      // Ein Klick, der eine Markierung beendet, meldet der Viewer nicht: Wer markiert, wollte kein Wort übernehmen
      onWordClick: (wort, seite) => rueckruf.current?.(wort, seite),
      pageOverlay: (seite, ebene) => {
        setEbenen((alt) => new Map(alt).set(seite, ebene));
        return () =>
          setEbenen((alt) => {
            if (alt.get(seite) !== ebene) return alt;
            const rest = new Map(alt);
            rest.delete(seite);
            return rest;
          });
      },
    });
    setAnsicht({ viewer: neu, text });
    return () => {
      ende.abort();
      setAnsicht(null);
      neu.destroy();
      setInfo(null);
      setEbenen(new Map());
    };
  }, [schluessel]);
  // Zu einer Fundstelle rollt der Viewer selbst, nur seinen Bereich, nie die Seite: Wer im Formular tippt, bleibt, wo er
  // ist. Steht ihre Box schon ganz in der Fläche, rollt nichts. Die Box ist ein Anteil der Seite, der Viewer rechnet in Punkt
  const zeigen = useCallback<FundZeigen>(
    (fund) => {
      const groesse = info?.sizes[fund.seite - 1];
      if (!viewer || !groesse) return;
      const box = flaeche.current?.querySelector(`[data-fund-box="${fund.nr}"]`)?.getBoundingClientRect();
      const rahmen = flaeche.current?.getBoundingClientRect();
      if (box && rahmen && box.top >= rahmen.top && box.bottom <= rahmen.bottom && box.left >= rahmen.left && box.right <= rahmen.right) return;
      // Mit Rand: Kontur und Nummer an der Box sollen mit ins Bild, nicht an der Kante abgeschnitten stehen
      const { x, y, breite, hoehe } = fund.box;
      const rand = FUND_RAND_PT;
      viewer.show({
        page: fund.seite,
        boxes: [
          { x: x * groesse.width - rand, y: y * groesse.height - rand, width: breite * groesse.width + 2 * rand, height: hoehe * groesse.height + 2 * rand },
        ],
      });
    },
    [viewer, info],
  );
  const [spalte, setSpalte] = useState(false);
  useEffect(() => setSpalte(flaeche.current ? imSpalte(flaeche.current) : false), []);
  useSpaltenAnsicht(spalte ? zeigen : null);
  return { flaeche, viewer, text: ansicht?.text ?? null, info, ebenen, zeigen };
}

/** „Öffnen“ im eigenen Tab, am Ende der Leiste. Eng (Ansicht bis 360 px) nur das Symbol mit dem Namen */
export function Oeffnen({ oeffnen, eng }: { oeffnen: string; eng: boolean }) {
  return eng ? (
    <NewTabLink className="btn btn-sm btn-ghost btn-icon" href={oeffnen} aria-label="Öffnen" title="Öffnen">
      <Icon name="external" size={16} />
    </NewTabLink>
  ) : (
    <NewTabLink className="btn btn-sm btn-ghost" href={oeffnen}>
      <Icon name="external" size={16} />
      Öffnen
    </NewTabLink>
  );
}

/**
 * Vorschau eines Belegs mit dem Viewer aus @speicherstadt/pdf (#2155): Seiten als Bilder vom Server mit unsichtbarem Text
 * zum Markieren, Kopieren und Anklicken (`onWort`), Seite, Zoom (auch mit Gesten), ganze Seite und Drehen; im Blatt dazu
 * Suche im Text und Drucken. Ein Bildbeleg ist ein Dokument mit einer Seite, ohne Text. Seine Leiste stellt Haben
 * selbst hin (`createToolbar`), mit dem Schalter der Fundstellen und „Öffnen“ im eigenen Tab als eigenen Teilen, darunter
 * `wahl`; die nummerierten Boxen der Fundstellen liegen in seiner Ebene je Seite (DESIGN.md, „Seitenansicht des Belegs“).
 */
export function Belegansicht({
  quelle,
  oeffnen,
  onWort,
  wahl,
}: {
  quelle: Belegquelle;
  /** Adresse der Originaldatei, für „Öffnen“ im eigenen Tab */
  oeffnen: string;
  onWort?: WortKlick;
  /** Zeile unter der Leiste über den Seiten, etwa die Wahl des Feldes für ein angeklicktes Wort */
  wahl?: ReactNode;
}) {
  useTastenkuerzel(SEITENANSICHT_GRUPPE, {});
  const { ref, step } = useWidthStep(leistenBreite);
  const { flaeche, viewer, text, info, ebenen, zeigen } = useViewer(quelle, oeffnen, onWort);
  const { leiste, plaetze } = useLeiste(viewer, step);
  const { halt, knopf, gehe, holeNach, betreteMitTab } = useWortHalt(viewer, onWort ? text : null);
  const mehr = info && info.pages > SEITEN_HOECHSTENS ? info.pages : null;
  return (
    <div className={step === "eng" ? "beleg-ansicht beleg-ansicht-eng" : "beleg-ansicht"} ref={ref} onBlur={holeNach}>
      <div ref={leiste} className="beleg-ansicht-leiste" />
      {wahl && <div className="beleg-ansicht-wahl">{wahl}</div>}
      <div ref={flaeche} className="beleg-ansicht-flaeche" onKeyDown={betreteMitTab} />
      {mehr && (
        <p className="beleg-ansicht-mehr small muted">
          Die Vorschau zeigt die ersten {SEITEN_HOECHSTENS} von {mehr} Seiten. <NewTabLink href={oeffnen}>Ganze Datei öffnen</NewTabLink>
        </p>
      )}
      {/* Habens Teile der Leiste: das Auge der Fundstellen und „Öffnen“ im eigenen Tab */}
      {plaetze && createPortal(<FundSchalter />, plaetze.auge)}
      {plaetze && createPortal(<Oeffnen oeffnen={oeffnen} eng={step === "eng"} />, plaetze.oeffnen)}
      {/* Das mit der Tastatur gewählte Wort und die Boxen der Fundstellen in der Ebene jeder Seite: Sie drehen und zoomen mit ihr */}
      {[...ebenen].map(([seite, ebene]) =>
        createPortal(
          <>
            {onWort && halt?.seite === seite && <WortHalt halt={halt} knopf={knopf} gehe={gehe} onWort={onWort} />}
            <FundBoxen seite={seite} />
          </>,
          ebene,
          `seite-${seite}`,
        ),
      )}
      <FundListe zeigen={zeigen} />
    </div>
  );
}
