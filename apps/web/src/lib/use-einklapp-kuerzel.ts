import { useSyncExternalStore } from "react";
import { readNavCollapsed, saveNavCollapsed } from "./nav-rail.ts";
import { SEITENLEISTE_GRUPPE } from "./tastenkuerzel.ts";
import { useTastenkuerzel } from "./use-tastenkuerzel.ts";

/** Ab dieser Breite steht die Seitenleiste neben der Seite (styles.css) */
export const DESKTOP_MEDIA = "(min-width: 861px)";

const abonniereDesktop = (melde: () => void) => {
  const media = window.matchMedia(DESKTOP_MEDIA);
  media.addEventListener("change", melde);
  return () => media.removeEventListener("change", melde);
};

/**
 * Strg+B bzw. ⌘+B klappt am Desktop die Seitenleiste ein und aus; nicht in Feldern (dort ist es Fett) und nicht über Dialogen.
 * Schmaler gibt es keine Seitenleiste: Dann ist das Kürzel abgemeldet und steht nicht in der Übersicht
 */
export function useEinklappKuerzel() {
  const desktop = useSyncExternalStore(
    abonniereDesktop,
    () => window.matchMedia(DESKTOP_MEDIA).matches,
    () => false,
  );
  useTastenkuerzel(
    SEITENLEISTE_GRUPPE,
    {
      einklappen: () => {
        const collapsed = !readNavCollapsed();
        // Verschwindet die Fassung oder das Dropdown an der Marke mit dem Fokus, geht er auf den Knopf der sichtbaren (WCAG 2.4.3)
        const fokusInFassung = document.activeElement?.closest(".nav-variante, .firma-dropdown");
        saveNavCollapsed(collapsed);
        if (fokusInFassung) document.querySelector<HTMLElement>(`.nav-variante-${collapsed ? "rail" : "voll"} .nav-collapse-btn`)?.focus();
      },
    },
    { aktiv: desktop },
  );
}
