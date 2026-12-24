import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { DocumentPreview } from "./DocumentPreview.tsx";
import { Icon } from "./Icon.tsx";

/**
 * „Vorschau“ in der Leiste unten am Handy (`ActionBar`). `triggerRef` bleibt der Knopf im Kopf: Anheften, Ausblenden und
 * Schließen geben den Fokus dorthin zurück, und anheften lässt sich nur am Laptop. Die Überblendung am Handy merkt sich den
 * Knopf in der Leiste als Auslöser; Safari fokussiert Knöpfe beim Tippen nicht, deshalb hier ausdrücklich
 */
export function ActionBarPreviewButton({ preview, text }: { preview: DocumentPreview; text?: string }) {
  const barButton = useRef<HTMLButtonElement>(null);
  return (
    <PreviewButton
      text={text}
      preview={{
        ...preview,
        triggerRef: barButton,
        openOverlay: () => {
          barButton.current?.focus({ preventScroll: true });
          preview.openOverlay();
        },
      }}
    />
  );
}

/**
 * Split-Button nach dem Muster „Menu Button“ der WAI-ARIA APG: Hauptaktion und Pfeil sind getrennt fokussierbar, das
 * Menü öffnet mit Enter, Leertaste oder Pfeil und hält den Fokus in seinen Einträgen. Ohne Platz zum Anheften (Handy,
 * schmales Fenster) entfällt der Pfeil.
 */
export function PreviewButton({
  preview,
  text = "Vorschau",
}: {
  preview: DocumentPreview /** Am Handy beim Beleg „Beleg“: Die Leiste hat sonst keinen Platz */;
  text?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const hintId = useId();

  const closeMenu = (focusArrow: boolean) => {
    setMenuOpen(false);
    if (focusArrow) arrow.current?.focus();
  };

  useEffect(() => {
    if (!menuOpen) return;
    menuItems(menu.current)[0]?.focus();
    const outside = (e: PointerEvent) => {
      if (!group.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menuOpen]);

  // Wird das Fenster schmal, während das Menü offen ist, verschwindet der Pfeil mit ihm
  useEffect(() => {
    if (!preview.canPin) setMenuOpen(false);
  }, [preview.canPin]);

  const main = (
    <button
      ref={preview.triggerRef}
      type="button"
      className="btn"
      aria-haspopup="dialog"
      // Kopf und Leiste am Handy heißen beim Beleg verschieden („Vorschau“, „Beleg“); ActionBar findet ihn darüber
      data-action="preview"
      onClick={() => {
        setMenuOpen(false);
        preview.openOverlay();
      }}
    >
      <Icon name="eye" size={16} />
      {text}
    </button>
  );
  const onArrowKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setMenuOpen(true);
    }
  };

  const onMenuKey = (e: KeyboardEvent) => {
    const all = menuItems(menu.current);
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    };
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(all.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      closeMenu(true);
    } else if (e.key === "Tab") setMenuOpen(false);
  };

  const toggle = () => {
    closeMenu(true);
    if (preview.pinned) preview.unpin();
    else preview.pin();
  };

  // Immer dieselbe Hülle: Sonst baute React den Knopf neu auf, sobald der Pfeil entfällt, und der Fokus wäre weg (auch beim Zoomen)
  return (
    <div
      ref={group}
      className={preview.canPin ? "split-btn" : "split-btn-solo"}
      role={preview.canPin ? "group" : undefined}
      aria-label={preview.canPin ? "Vorschau" : undefined}
    >
      {main}
      {preview.canPin && (
        <button
          ref={arrow}
          type="button"
          className="btn split-btn-arrow"
          aria-label="Weitere Vorschau-Optionen"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          onClick={() => setMenuOpen((open) => !open)}
          onKeyDown={onArrowKey}
        >
          <Icon name="chevron-down" size={16} />
        </button>
      )}
      {preview.canPin && menuOpen && (
        <div ref={menu} id={menuId} role="menu" aria-label="Vorschau" className="split-menu" onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" tabIndex={-1} aria-describedby={hintId} onClick={toggle}>
            <Icon name={preview.pinned ? "eye-off" : "pin"} />
            <span className="split-menu-text">
              <span>{preview.pinned ? "Vorschau abheften" : "Neben Formular anheften"}</span>
              <span id={hintId} className="small muted">
                {preview.pinned ? "Formular wieder in voller Breite" : "Formular und Vorschau nebeneinander"}
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []);
}
