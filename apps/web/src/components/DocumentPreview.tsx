import { type ReactNode, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { scrollleisteMerken } from "../lib/seitensperre.ts";
import { useWidthStep } from "../lib/use-width-step.ts";
import {
  browserStorage,
  type PreviewConfig,
  type PreviewMode,
  INVOICE_PREVIEW,
  previewColumns,
  previewLayout,
  readPreviewMode,
  writePreviewMode,
} from "../lib/vorschau.ts";
import { Icon } from "./Icon.tsx";
import { PreviewDialog } from "./PreviewDialog.tsx";
import { PreviewSplitter, usePreviewShare } from "./PreviewSplitter.tsx";
import { SheetScroll } from "./SheetScroll.tsx";

/**
 * Eine Vorschau-Hülle für alle Belegeditoren (#357): Der Split-Button „Vorschau“ im Seitenkopf öffnet die Überblendung
 * oder heftet die Vorschau neben das Formular. Das Formular wird dabei nie neu aufgebaut, Eingaben und Scrollposition
 * bleiben. Die Vorschau selbst steht nur im Dokument, wenn sie zu sehen ist; ausgeblendet rechnet sie nicht mit.
 */
export type DocumentPreview = {
  config: PreviewConfig;
  /** An den Container aus Formular und Vorschau: Seine Breite entscheidet, ob Anheften geht */
  layoutRef: RefObject<HTMLDivElement | null>;
  /**
   * Breite des Containers. `PreviewLayout` misst sie selbst: In der Serie baut Speichern das Formular samt Container neu auf,
   * der Seitenkopf mit dem Knopf bleibt stehen (#3829); an den alten Container gebunden hieße die Breite dann 0
   */
  onWidth: (px: number) => void;
  /** Hauptknopf „Vorschau“: Dorthin kehrt der Fokus zurück, wenn die angeheftete Vorschau verschwindet */
  triggerRef: RefObject<HTMLButtonElement | null>;
  canPin: boolean;
  pinned: boolean;
  /** Die angeheftete Vorschau fährt gerade; nur auf Zuruf, beim Laden und beim Ändern der Fenstergröße steht sie einfach da */
  paneMotion: PaneMotion;
  paneSettled: () => void;
  overlayOpen: boolean;
  /** Zählt jedes Öffnen: Wer klickt, während die Leiste noch hinausfährt, bekommt eine neue, statt ins Leere zu klicken */
  overlayRun: number;
  openOverlay: () => void;
  /** Spalte „Gestaltung“ neben dem Blatt; sie steht nur in der Überblendung, angeheftet wäre neben Formular und Blatt kein Platz */
  designOpen: boolean;
  openDesign: () => void;
  toggleDesign: () => void;
  /** Sofort beim Schließen, nicht erst nach der Fahrt: Wer dann schon im Formular ist, behält dort den Fokus */
  overlayClosing: () => void;
  closeOverlay: () => void;
  pin: () => void;
  unpin: () => void;
  /** „Vergrößern“ in der angehefteten Spalte; bekommt nach dem Anheften den Fokus, wenn der Auslöser dabei verschwand (Beleg) */
  paneFocusRef: RefObject<HTMLButtonElement | null>;
};

type PaneMotion = "in" | "out" | null;

/** `erneutLesen`: Ändert es sich, gilt die gemerkte Wahl neu, die inzwischen eine andere Vorschau geändert haben kann */
export function useDocumentPreview(config: PreviewConfig = INVOICE_PREVIEW, erneutLesen?: boolean): DocumentPreview {
  const layoutRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [stored, setStored] = useState<PreviewMode | null>(null);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [overlayRun, setOverlayRun] = useState(0);
  const [designOpen, setDesignOpen] = useState(false);
  const [paneMotion, setPaneMotion] = useState<PaneMotion>(null);
  // Steht „Vorschau“ erst nach dem Ausblenden im Kopf (Beleg), bekommt der neue Knopf den Fokus nach dem Zeichnen
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus > 0) triggerRef.current?.focus({ preventScroll: true });
  }, [refocus]);
  // Umgekehrt nach dem Anheften: Verschwindet „Vorschau“ samt Pfeil aus dem Kopf, stünde der Fokus sonst auf <body>
  const paneFocusRef = useRef<HTMLButtonElement>(null);
  const [pinFocus, setPinFocus] = useState(0);
  useEffect(() => {
    if (pinFocus > 0 && document.activeElement === document.body) paneFocusRef.current?.focus({ preventScroll: true });
  }, [pinFocus]);

  // Erst im Browser: localStorage gibt es auf dem Server nicht, ebenso die Breite (PreviewLayout)
  // Im Layout-Effekt: Sonst stünde die Spalte nach altem Stand ein Bild lang da
  // biome-ignore lint/correctness/useExhaustiveDependencies: `erneutLesen` ist nur der Anlass, neu zu lesen
  useLayoutEffect(() => setStored(readPreviewMode(browserStorage(), config.key)), [config.key, erneutLesen]);

  const { canPin, pinned } = previewLayout(stored, width, config);

  // Falls das Ende der Fahrt nie gemeldet wird (Tab im Hintergrund), steht sonst dauerhaft eine leere Spalte da
  useEffect(() => {
    if (!paneMotion) return;
    const settle = window.setTimeout(() => setPaneMotion(null), 500);
    return () => window.clearTimeout(settle);
  }, [paneMotion]);

  const choose = useCallback(
    (mode: PreviewMode) => {
      setStored(mode);
      writePreviewMode(browserStorage(), mode, config.key);
    },
    [config.key],
  );

  const showOverlay = (withDesign: boolean) => {
    // Safari und Firefox auf dem Mac fokussieren Knöpfe beim Klick nicht: Dann steht der Fokus auf <body>
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : triggerRef.current;
    // Vor der Sperre messen, solange die Scrollleiste noch steht
    scrollleisteMerken();
    setDesignOpen(withDesign);
    setOverlayRun((run) => run + 1);
    setOverlayOpen(true);
  };

  return {
    config,
    layoutRef,
    onWidth: setWidth,
    triggerRef,
    paneFocusRef,
    canPin,
    pinned,
    paneMotion,
    paneSettled: () => setPaneMotion(null),
    overlayOpen,
    overlayRun,
    openOverlay: () => showOverlay(false),
    designOpen,
    openDesign: () => showOverlay(true),
    toggleDesign: () => setDesignOpen((open) => !open),
    overlayClosing: () => {
      // Zurück auf den Auslöser, ohne dass die Seite dorthin springt (er steht im festen Kopf oder in der Vorschau)
      (returnFocus.current?.isConnected ? returnFocus.current : triggerRef.current)?.focus({ preventScroll: true });
    },
    closeOverlay: () => setOverlayOpen(false),
    pin: () => {
      setPaneMotion("in");
      choose("angeheftet");
      setPinFocus((n) => n + 1);
    },
    unpin: () => {
      if (pinned && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) setPaneMotion("out");
      choose("ueberblendung");
      triggerRef.current?.focus({ preventScroll: true });
      setRefocus((n) => n + 1);
    },
  };
}

/** Spalte mit einer Originaldatei: Bis 480 px Breite zeigen „Vergrößern“ und „Ausblenden“ nur das Symbol */
const paneStep = (px: number) => (px > 480 ? "breit" : "schmal");

/** Kopf der angehefteten Spalte; Gestaltung und Vergrößern öffnen die Überblendung */
function PaneHead({ preview, caption, withDesign }: { preview: DocumentPreview; caption: ReactNode; withDesign: boolean }) {
  return (
    <div className="preview-pane-head">
      <span className="small muted">{caption}</span>
      <div className="preview-pane-actions">
        {withDesign && (
          <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label="Gestaltung" aria-haspopup="dialog" onClick={preview.openDesign}>
            <Icon name="settings" size={16} />
          </button>
        )}
        {/* In der schmalen Spalte nur die Symbole; der Text bleibt der Name des Knopfs */}
        <button ref={preview.paneFocusRef} type="button" className="btn btn-sm btn-ghost" aria-haspopup="dialog" onClick={preview.openOverlay}>
          <Icon name="expand" size={16} />
          <span className="preview-pane-label">Vergrößern</span>
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={preview.unpin}>
          <Icon name="eye-off" size={16} />
          <span className="preview-pane-label">Ausblenden</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Container für Formular (children) und Vorschau (sheet); angeheftet zwei Spalten, sonst hat das Formular die volle Breite.
 * Das Blatt einer Rechnung steht rechts und scrollt in einer Karte; eine Originaldatei (`file`, der Beleg beim Prüfen) steht links, und ihre
 * Seitenansicht füllt die Spalte und rollt selbst.
 */
export function PreviewLayout({
  preview,
  label,
  caption,
  sheet,
  design,
  file = false,
  children,
}: {
  preview: DocumentPreview;
  label: string;
  caption: ReactNode;
  sheet: ReactNode;
  file?: boolean;
  /** Spalte zum Ändern der Gestaltung; beim Schließen der Überblendung fallen ungespeicherte Änderungen weg, sonst zeigte das Blatt etwas anderes als das PDF */
  design?: { panel: ReactNode; onClosed: () => void };
  children: ReactNode;
}) {
  const { layoutRef, onWidth } = preview;
  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    const resize = new ResizeObserver(([entry]) => onWidth(entry?.contentRect.width ?? layout.clientWidth));
    resize.observe(layout);
    return () => resize.disconnect();
  }, [layoutRef, onWidth]);
  // Hinausfahrend bleibt die Spalte bis zum Schluss: So springt das Formular einmal auf volle Breite, statt mitzufließen
  const leaving = preview.paneMotion === "out";
  // Ohne Blatt (noch keine Datei gewählt, #3753) keine leere Spalte und keine Überblendung
  const showPane = sheet !== null && (preview.pinned || leaving);
  const pane = useWidthStep(paneStep);
  const paneId = useId();
  const side = file ? "links" : "rechts";
  // Hier statt im Editor: Beim Ziehen zeichnet sich nur die Hülle neu, nicht das Formular
  const width = usePreviewShare(preview.config);
  const splitter = showPane && preview.pinned && (
    <PreviewSplitter
      layoutRef={preview.layoutRef}
      paneId={paneId}
      config={preview.config}
      side={side}
      label={file ? "Breite des Belegs" : "Breite der Vorschau"}
      onDrag={width.setShare}
      onSave={width.save}
    />
  );
  return (
    <div
      ref={preview.layoutRef}
      className={file ? "preview-layout preview-layout-file" : "preview-layout"}
      data-pinned={showPane || undefined}
      style={showPane ? { gridTemplateColumns: previewColumns(width.share, preview.config, side) } : undefined}
    >
      {!file && children}
      {!file && splitter}
      {showPane && (
        <section
          id={paneId}
          className="preview-pane"
          ref={file ? pane.ref : undefined}
          data-breite={file ? pane.step : undefined}
          aria-label={label}
          data-motion={preview.paneMotion ?? undefined}
          inert={leaving}
          onTransitionEnd={(e) => {
            if (e.target === e.currentTarget) preview.paneSettled();
          }}
        >
          <PaneHead preview={preview} caption={caption} withDesign={design !== undefined} />
          {file ? <div className="preview-pane-file">{sheet}</div> : <SheetScroll className="preview-pane-body">{sheet}</SheetScroll>}
        </section>
      )}
      {file && splitter}
      {file && children}
      {sheet !== null && preview.overlayOpen && (
        <PreviewDialog
          key={preview.overlayRun}
          label={label}
          caption={caption}
          onClosing={preview.overlayClosing}
          onDismissed={() => design?.onClosed()}
          onClose={preview.closeOverlay}
          designPanel={design?.panel}
          designOpen={preview.designOpen}
          onToggleDesign={preview.toggleDesign}
        >
          {sheet}
        </PreviewDialog>
      )}
    </div>
  );
}
