import { type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { marke } from "../lib/produktname.ts";
import { DEFAULT_MODE, DEFAULT_THEME, type ModeId, readMode, readTheme, subscribeTheme, type ThemeId } from "../lib/theme.ts";
import { type Column, themeLabel } from "../lib/theme-picker.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { type OptionItem, OptionRow, optionId, pointerMoved } from "./OptionList.tsx";
import { useSheet } from "./OptionSheet.tsx";
import { useClickOutside } from "./Select.tsx";
import { ThemeSheet } from "./ThemeSheet.tsx";
import { useFloatingPosition, useThemeColumns, useThemePickerKeys } from "./ThemePickerControls.ts";

const MODE_ICON: Record<ModeId, IconName> = { system: "monitor", hell: "sun", dunkel: "moon" };

/**
 * Farbe und Modus unten in der Navigation, ein Feld mit einer Liste in zwei Spalten: links die Farbe, rechts der Modus,
 * je Spalte ein Haken am Gewählten. Bei fester Farbe bleibt nur der Modus.
 *
 * Muster: der Knopf ist eine Select-Only Combobox (wie `Select`), die zwei Listen steuert (`aria-controls` nennt beide);
 * jede Spalte ist eine eigene `listbox` mit Überschrift und genau einem gewählten Eintrag. Zwei Listen statt einer mit
 * zwei Gruppen, weil eine Liste mit Einfachauswahl nur einen gewählten Eintrag kennt; `menuitemradio` passte zu den
 * Haken, aber ein Menü löst Befehle aus und nimmt den Fokus, die Auswahl zeigt einen Wert. Der Fokus bleibt am Knopf,
 * `aria-activedescendant` zeigt auf die Zeile in der aktiven Spalte.
 *
 * Tasten wie in `Select`, dazu Pfeil links und rechts für die Spalte. Die Liste bleibt nach der Wahl offen; Pfeiltasten
 * und Maus zeigen die Zeile zur Probe, Esc schließt und zeigt wieder die gespeicherte Wahl. Im Handy-Menü steht die Liste
 * in voller Breite unter dem Knopf; bis 640px öffnet statt ihrer ein Blatt von unten (`ThemeSheet`), wie die übrigen
 * Auswahllisten am Handy.
 */
export function ThemePicker() {
  const { theme: basis, modus } = marke();
  const theme = useSyncExternalStore(subscribeTheme, readTheme, () => basis ?? DEFAULT_THEME);
  const mode = useSyncExternalStore(subscribeTheme, readMode, () => modus ?? DEFAULT_MODE);
  const id = useId();
  const ids = { label: `${id}-label`, color: `${id}-theme`, mode: `${id}-mode` };
  const wrapper = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sheet = useSheet();
  const sheetId = `${id}-sheet`;
  // Wer zuletzt bewegt hat, wie in `Select`: Tastatur zeigt am aktiven Eintrag den Fokusring, die Maus nur die Tönung
  const [keyboard, setKeyboard] = useState(false);
  const { colors, modes, selected, lists, open, column, close, switchTo, asPointer } = useThemeColumns(theme, mode, sheet, !!basis);

  useClickOutside(wrapper, open, close);
  const onKeyDown = useThemePickerKeys({ lists, open, column, selected, columns: [colors, modes], switchTo, close });
  const position = useFloatingPosition(wrapper, listRef, open);

  const columnProps = (c: Column) => ({
    active: c === column ? lists[c].active : -1,
    onHover: (row: number) => asPointer(() => (c === column && lists[c].open ? lists[c].step({ type: "move", row }) : switchTo(c, row))),
    onSelect: (row: number) => {
      if (c !== column || !lists[c].open) switchTo(c, row);
      lists[c].step({ type: "select", row });
    },
  });
  const activeId = open && !sheet && lists[column].active >= 0 ? optionId(column === 0 ? ids.color : ids.mode, lists[column].active) : undefined;
  // Rollt die Liste (niedriges Fenster), bleibt die aktive Zeile ganz im Bild, wie in `Select` (Befund Codex)
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.closest(".combobox-option")?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <div
      ref={wrapper}
      className="nav-theme"
      // Nur echte Bewegung: Safari meldet beim Rollen der Liste unter dem ruhenden Zeiger ein mousemove (pointerMoved)
      onMouseMove={(event) => {
        if (keyboard && pointerMoved(event)) setKeyboard(false);
      }}
    >
      {/* Kein <label>: Es reichte den Klick an den Knopf weiter und öffnete die Liste; wie bei <select> fokussiert es nur */}
      <span id={ids.label} className="nav-theme-label" onClick={() => wrapper.current?.querySelector("button")?.focus()}>
        Darstellung
      </span>
      <ThemePickerButton
        buttonRef={button}
        labelId={ids.label}
        sheet={sheet}
        controls={open ? (sheet ? sheetId : basis ? ids.mode : `${ids.color} ${ids.mode}`) : undefined}
        activeId={activeId}
        open={open}
        theme={basis ? undefined : theme}
        mode={mode}
        onKey={(event) => {
          onKeyDown(event);
          // Nur Tasten, die die Liste verarbeitet, gelten als Tastatur; Umschalt allein beendet sonst keine Probe der Maus
          if (event.defaultPrevented) setKeyboard(true);
        }}
        onPress={() => {
          setKeyboard(false);
          if (open) close();
          else switchTo(basis ? 1 : 0);
        }}
        onLeave={(event) => {
          if (wrapper.current?.contains(event.relatedTarget as Node | null)) return;
          if (open) close();
        }}
      />
      {open && sheet && <ThemeSheet id={sheetId} theme={basis ? undefined : theme} mode={mode} returnFocus={button} onClose={close} />}
      {open && !sheet && (
        // Ein Klick in die Liste nimmt dem Knopf nicht den Fokus, sonst schlösse sie vor dem Klick
        <div
          ref={listRef}
          className={keyboard ? "theme-picker-list nav-tone option-list-with-check option-list-keyboard" : "theme-picker-list nav-tone option-list-with-check"}
          style={position}
          onMouseDown={(event) => event.preventDefault()}
          // Verlässt die Maus die Liste, endet ihre Probe: Was dann zu sehen ist, ist die Wahl. Hat zuletzt die Tastatur
          // bewegt, bleibt deren Zeile, sonst übernähme Enter eine andere
          onMouseLeave={() => {
            if (!keyboard && lists[column].open) lists[column].step({ type: "move", row: Math.max(selected[column], 0) });
          }}
        >
          {!basis && <ThemePickerColumn id={ids.color} title="Farbe" items={colors} renderLabel={renderColor} {...columnProps(0)} />}
          <ThemePickerColumn id={ids.mode} title="Modus" items={modes} renderLabel={renderMode} {...columnProps(1)} />
        </div>
      )}
    </div>
  );
}

/** Der Knopf des Felds: Select-Only Combobox, die beide Listen steuert; sein Text ist die Wahl („Wald · System“) */
function ThemePickerButton({
  buttonRef,
  labelId,
  sheet,
  controls,
  activeId,
  open,
  theme,
  mode,
  onKey,
  onPress,
  onLeave,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>;
  labelId: string;
  /** Am Handy öffnet ein Blatt (Dialog) statt der Liste */
  sheet: boolean;
  controls: string | undefined;
  activeId: string | undefined;
  open: boolean;
  theme?: ThemeId;
  mode: ModeId;
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onPress: () => void;
  onLeave: (event: FocusEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      role="combobox"
      aria-labelledby={labelId}
      aria-haspopup={sheet ? "dialog" : "listbox"}
      aria-expanded={open}
      aria-controls={controls}
      aria-activedescendant={activeId}
      className="nav-theme-button"
      onKeyDown={onKey}
      // Die Leertaste wählt schon beim Drücken; löste ein Browser beim Loslassen noch einen Klick aus, ginge die Liste
      // gleich wieder zu
      onKeyUp={(event) => {
        if (event.key === " ") event.preventDefault();
      }}
      onClick={(event) => {
        // Safari fokussiert Knöpfe beim Klick nicht; ohne Fokus erreichten Tasten und Blur die offene Liste nicht
        event.currentTarget.focus();
        onPress();
      }}
      onBlur={onLeave}
    >
      {theme && <span className="theme-swatch" data-swatch={theme} aria-hidden="true" />}
      <span className="nav-theme-value">{themeLabel(theme, mode)}</span>
      <Icon name="chevrons" size={14} />
    </button>
  );
}

const renderColor = (item: OptionItem) => (
  <span className="theme-picker-item">
    <span className="theme-swatch" data-swatch={item.key} aria-hidden="true" />
    {item.label}
  </span>
);

const renderMode = (item: OptionItem) => (
  <span className="theme-picker-item">
    <Icon name={MODE_ICON[item.key as ModeId]} size={16} />
    {item.label}
  </span>
);

/** Eine Spalte: Überschrift und ihre Liste, die nach der Überschrift heißt, mit den Zeilen der Optionsliste */
function ThemePickerColumn({
  id,
  title,
  items,
  renderLabel,
  active,
  onSelect,
  onHover,
}: {
  id: string;
  title: string;
  items: OptionItem[];
  renderLabel: (item: OptionItem) => ReactNode;
  active: number;
  onSelect: (row: number) => void;
  onHover: (row: number) => void;
}) {
  return (
    <div className="theme-picker-column">
      <div id={`${id}-title`} className="option-list-title">
        {title}
      </div>
      {/* Die Zeilen aus dem Kern (OptionRow); den Rahmen der Optionsliste braucht die Spalte nicht */}
      <div id={id} role="listbox" aria-labelledby={`${id}-title`}>
        {items.map((item, row) => (
          <OptionRow
            key={item.key}
            rowId={optionId(id, row)}
            item={item}
            active={row === active}
            checkmark
            renderLabel={renderLabel}
            onSelect={() => onSelect(row)}
            onHover={row !== active ? () => onHover(row) : undefined}
          />
        ))}
      </div>
    </div>
  );
}
