import { jumpTarget } from "./option-list.ts";
import { MODES, type ModeId, THEMES, type ThemeId } from "./theme.ts";

/**
 * Logik der Farbschema-Auswahl ohne React (`components/ThemePicker.tsx`): eine Liste mit zwei Spalten, links die Farbe,
 * rechts der Modus. Jede Spalte ist eine eigene Optionsliste; hier steht, was über beide hinweg gilt.
 */

/** 0 ist die Farbe, 1 der Modus */
export type Column = 0 | 1;

/** Was im Knopf steht: „Wald · System“ */
export function themeLabel(theme: ThemeId | undefined, mode: ModeId): string {
  const color = THEMES.find((t) => t.id === theme)?.label ?? theme;
  const modeLabel = MODES.find((m) => m.id === mode)?.label ?? mode;
  return color ? `${color} · ${modeLabel}` : modeLabel;
}

/**
 * Pfeil links und rechts wechseln bei offener Liste die Spalte; am Rand bleibt die Spalte stehen (kein Umlauf, wie in
 * einem Raster nach WAI-ARIA). null heißt: Die Taste gehört der Spalte selbst (hoch, runter, Enter …) oder nichts.
 */
export function columnKey(key: string, mod: { alt: boolean; ctrl: boolean; meta: boolean }, open: boolean): Column | null {
  if (!open || mod.alt || mod.ctrl || mod.meta) return null;
  if (key === "ArrowLeft") return 0;
  if (key === "ArrowRight") return 1;
  return null;
}

/**
 * Sprung per Buchstabe über beide Spalten: „o“ geht zu Ozean, „d“ zu Dunkel. Gesucht wird ab der aktiven Zeile in der
 * Reihenfolge Farben, dann Modi, wie in einer Liste; null heißt: kein Eintrag passt.
 */
export function jumpInColumns(
  columns: readonly [readonly string[], readonly string[]],
  active: { column: Column; row: number } | null,
  text: string,
): { column: Column; row: number } | null {
  const [left, right] = columns;
  const start = active === null ? -1 : active.column === 0 ? active.row : left.length + active.row;
  const target = jumpTarget([...left, ...right], start, text);
  if (target < 0) return null;
  return target < left.length ? { column: 0, row: target } : { column: 1, row: target - left.length };
}

/** Was eine Spalte gerade zur Probe zeigt; null heißt: ihr gespeicherter Wert */
export interface Preview {
  theme: ThemeId | null;
  mode: ModeId | null;
}

/** So lange ruht die Maus auf einer Zeile, bevor die Probe sie zeigt */
export const HOVER_DELAY_MS = 150;

const isEmpty = (preview: Preview) => preview.theme === null && preview.mode === null;

/**
 * Wann eine Probe zu sehen ist. Die Maus probt erst nach `HOVER_DELAY_MS`, Pfeiltasten sofort, das Ende einer Probe
 * gilt sofort. `stop` räumt beim Abbau auf. Über Gerätewechsel und andere Tabs hält `previewTheme` (lib/theme.ts) die
 * sichtbare Probe; eine wartende erscheint erst nach ihrer Zeit.
 */
export function previewControl(
  show: (preview: Preview | null) => void,
  clock: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout } = globalThis,
) {
  let target: Preview = { theme: null, mode: null };
  let visible: Preview = target;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reveal = () => {
    visible = target;
    show(isEmpty(visible) ? null : visible);
  };
  return {
    preview(part: Partial<Preview>, fromPointer: boolean) {
      target = { ...target, ...part };
      clock.clearTimeout(timer);
      if (fromPointer && Object.values(part).some((value) => value !== null)) timer = clock.setTimeout(reveal, HOVER_DELAY_MS);
      else reveal();
    },
    stop() {
      clock.clearTimeout(timer);
      if (!isEmpty(visible)) show(null);
    },
  };
}
