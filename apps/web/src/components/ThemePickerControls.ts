import { type CSSProperties, type KeyboardEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { continueTyping, isTyping, selectKey, type TypeaheadBuffer } from "../lib/option-list.ts";
import { deviceIsDark, MODES, type ModeId, previewTheme, saveMode, saveTheme, subscribeDevice, THEMES, type ThemeId } from "../lib/theme.ts";
import { type Column, columnKey, jumpInColumns, type Preview, previewControl } from "../lib/theme-picker.ts";
import { type OptionItem, rowsOf, useOptionList } from "./OptionList.tsx";

/** Steuerung der Farbschema-Auswahl (ThemePicker.tsx): Spalten, Probe, Tasten und Lage der Liste */

/**
 * Zustand beider Spalten: Einträge, je eine Optionsliste (`useOptionList`) mit Probe, welche Spalte aktiv ist, Wechsel
 * und Schließen. Offen ist die Liste, solange eine Spalte offen ist; die offene ist die aktive. Im Blatt am Handy (`sheet`)
 * gibt es keine Probe: Es zeigt die gespeicherte Wahl angehakt, auch wenn eine Taste die Liste woanders öffnet (Ende, Buchstabe).
 */
export function useThemeColumns(theme: ThemeId, mode: ModeId, sheet: boolean, fixed: boolean) {
  const dark = useSyncExternalStore(subscribeDevice, deviceIsDark, () => false);

  const colors: OptionItem[] = fixed ? [] : THEMES.map((t) => ({ key: t.id, label: t.label, selected: t.id === theme }));
  const modes: OptionItem[] = MODES.map((m) => ({
    key: m.id,
    label: m.label,
    selected: m.id === mode,
    ...(m.id === "system" ? { description: dark ? "Gerät gerade dunkel" : "Gerät gerade hell" } : {}),
  }));
  const selected = [colors.findIndex((e) => e.selected), modes.findIndex((e) => e.selected)] as const;

  const { preview, asPointer } = usePreview();

  const colorList = useOptionList({
    rows: rowsOf(colors),
    selected: selected[0],
    keepOpen: true,
    onSelect: (key) => key !== theme && saveTheme(key as ThemeId),
    onPreview: (key) => preview({ theme: sheet ? null : (key as ThemeId | null) }),
  });
  const modeList = useOptionList({
    rows: rowsOf(modes),
    selected: selected[1],
    keepOpen: true,
    onSelect: (key) => key !== mode && saveMode(key as ModeId),
    onPreview: (key) => preview({ mode: sheet ? null : (key as ModeId | null) }),
  });
  const lists = [colorList, modeList] as const;
  // Offen ist die Liste, solange eine Spalte offen ist; die offene ist die aktive
  const open = colorList.open || modeList.open;
  const column: Column = fixed || modeList.open ? 1 : 0;

  function close() {
    colorList.step({ type: "cancel" });
    modeList.step({ type: "cancel" });
  }

  /** In die andere Spalte, auf `row` oder den gewählten Eintrag dort */
  function switchTo(target: Column, row?: number) {
    if (fixed && target === 0) return;
    lists[target === 0 ? 1 : 0].step({ type: "cancel" });
    const next = lists[target];
    if (next.open) {
      if (row !== undefined) next.step({ type: "move", row });
    } else next.step({ type: "open", row: row ?? Math.max(selected[target], 0) });
  }

  return { colors, modes, selected, lists, open, column, close, switchTo, asPointer };
}

/** Zeigt die Probe beider Spalten; ohne Probe wieder die gespeicherte Wahl */
export function showPreview(preview: Preview | null) {
  // Nur die geprobte Spalte; die andere liest lib/theme.ts beim Zeigen, auch wenn ein anderer Tab sie inzwischen ändert
  previewTheme(preview);
}

/**
 * Probe je Spalte (`previewControl`): aktiv ist immer nur eine, die andere zeigt dabei ihren gespeicherten Wert. Was
 * `step` in `asPointer` an Probe meldet, kommt von der Maus und wartet aufs Verweilen.
 */
function usePreview() {
  const control = useRef<ReturnType<typeof previewControl> | null>(null);
  control.current ??= previewControl(showPreview);
  const fromPointer = useRef(false);
  // Verschwindet das Feld mit offener Liste (Navigation zu), bleibt keine Probe stehen. Über Gerätewechsel und andere Tabs
  // hält lib/theme.ts eine sichtbare Probe selbst
  useEffect(() => () => control.current?.stop(), []);
  const preview = (part: Partial<Preview>) => control.current?.preview(part, fromPointer.current);
  const asPointer = (run: () => void) => {
    fromPointer.current = true;
    try {
      run();
    } finally {
      fromPointer.current = false;
    }
  };
  return { preview, asPointer };
}

/** Tasten auf dem Knopf: Pfeil links und rechts wechseln die Spalte, alles andere wie in `Select` in der aktiven Spalte */
export function useThemePickerKeys({
  lists,
  open,
  column,
  selected,
  columns,
  switchTo,
  close,
}: {
  lists: readonly [ReturnType<typeof useOptionList>, ReturnType<typeof useOptionList>];
  open: boolean;
  column: Column;
  selected: readonly [number, number];
  columns: readonly [OptionItem[], OptionItem[]];
  switchTo: (target: Column, row?: number) => void;
  close: () => void;
}) {
  const buffer = useRef<TypeaheadBuffer>({ text: "", time: 0 });

  function jumpTo(char: string) {
    buffer.current = continueTyping(buffer.current, char, Date.now());
    const active = { column, row: open ? lists[column].active : selected[column] };
    const target = jumpInColumns([columns[0].map((e) => e.label), columns[1].map((e) => e.label)], active, buffer.current.text);
    if (!target) return;
    if (!open) lists[target.column].step({ type: "open", row: target.row });
    else if (target.column !== column) switchTo(target.column, target.row);
    else lists[column].step({ type: "move", row: target.row });
  }

  return function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.nativeEvent.isComposing) return;
    const mod = { alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey };
    const target = columns[0].length ? columnKey(event.key, mod, open) : null;
    if (target !== null) {
      event.preventDefault();
      buffer.current = { text: "", time: 0 };
      if (target !== column) switchTo(target);
      return;
    }
    const list = lists[column];
    const keyResult = selectKey(event.key, mod, {
      open,
      active: list.active,
      count: columns[column].length,
      selected: selected[column],
      typing: isTyping(buffer.current, Date.now()),
    });
    if (!keyResult) return;
    if (keyResult.prevent) event.preventDefault();
    if (keyResult.stop) event.stopPropagation();
    if (keyResult.action !== "type") buffer.current = { text: "", time: 0 };
    switch (keyResult.action) {
      case "open":
      case "move":
        return list.step({ type: keyResult.action, row: keyResult.row });
      case "select":
        return list.step({ type: "select", row: list.active, close: keyResult.close });
      case "cancel":
        return close();
      case "type":
        return jumpTo(keyResult.char);
    }
  };
}

/**
 * Wo die Liste steht: am Desktop rechts neben der Navigation (oder neben dem Menü der eingeklappten Leiste), unten
 * bündig mit dem Knopf und `position: fixed`, weil die Navigation rollt und überstehenden Inhalt abschneidet. Das Feld
 * zeichnet seinen Ring offen nach innen (styles.css), damit seine sichtbare Unterkante die der Liste ist. Am Handy (bis
 * 860px, styles.css) steht sie im Fluss unter dem Knopf; dann `undefined`.
 */
export function useFloatingPosition(
  wrapper: RefObject<HTMLDivElement | null>,
  listRef: RefObject<HTMLDivElement | null>,
  open: boolean,
): CSSProperties | undefined {
  const [position, setPosition] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const button = wrapper.current?.querySelector("button");
      const container = wrapper.current?.closest(".nav-flyout, .nav");
      if (!button || !container || window.matchMedia("(max-width: 860px)").matches) return setPosition(undefined);
      const buttonBottom = button.getBoundingClientRect().bottom;
      const next = {
        left: Math.round(container.getBoundingClientRect().right + 4),
        bottom: Math.max(8, Math.round(window.innerHeight - buttonBottom)),
        // Oben endet die Liste am Fensterrand, auch wenn der Knopf hoch steht (Menü der eingeklappten Leiste)
        maxHeight: Math.max(160, Math.round(buttonBottom - 8)),
      };
      setPosition((prev) => (prev?.left === next.left && prev.bottom === next.bottom && prev.maxHeight === next.maxHeight ? prev : next));
    };
    measure();
    // Im Fluss unter dem Knopf, am Handy: die Liste ins Bild holen, der Fokus bleibt am Knopf
    if (window.matchMedia("(max-width: 860px)").matches) listRef.current?.scrollIntoView({ block: "nearest" });
    const onScroll = (event: Event) => {
      if (!listRef.current?.contains(event.target as Node)) measure();
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", measure);
    };
  }, [open, wrapper, listRef]);
  return position;
}
