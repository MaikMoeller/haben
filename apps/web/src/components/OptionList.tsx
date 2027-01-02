import { type KeyboardEventHandler, type MouseEvent, type ReactNode, type Ref, type UIEvent, useContext, useRef, useState } from "react";
import { type ListEvent, type ListState, listStep, type Row } from "../lib/option-list.ts";
import { useTopLayer } from "../lib/use-top-layer.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { InSheet } from "./OptionSheet.tsx";
import { OptionActions } from "./OptionActions.tsx";

/** Ein Eintrag der Liste */
export interface OptionItem {
  key: string;
  label: string;
  /** Zweite Zeile, die zum Namen gehört, etwa Nummer und Ort eines Kontakts */
  meta?: ReactNode;
  /** Was das geschlossene Feld zeigt, wenn der Eintrag gewählt ist; ohne es der Name */
  closedLabel?: string;
  closedEnd?: string | undefined;
  /** Satz unter der Bezeichnung, vorgelesen als Beschreibung (aria-describedby), nicht als Name */
  description?: ReactNode;
  selected?: boolean;
  /**
   * Gesperrt mit Grund: Der Eintrag bleibt sichtbar und ansteuerbar, der Grund wird vorgelesen. Nur Text, kein Link: Der
   * Fokus bleibt am Feld und Tab schließt die Liste, die Tastatur erreichte einen Link nie
   */
  disabledReason?: ReactNode;
  className?: string;
}

/** Aktion der Fußzeile, etwa „Neuen Kunden anlegen“: keine Option, aber per Pfeiltaste erreichbar und mit Enter auszulösen */
export interface OptionAction {
  key: string;
  label: string;
  /** Pflicht: Das Symbol unterscheidet die Aktion sichtbar von einem Eintrag, etwa `plus` fürs Anlegen */
  icon: IconName;
  run: () => void;
}

/**
 * Hat sich die Maus wirklich bewegt? Safari meldet ein mousemove auch, wenn die Liste unter dem ruhenden Zeiger rollt,
 * etwa per Pfeiltaste; das zählte sonst als Überfahren, der aktive Eintrag spränge zur Zeile unter dem Zeiger.
 */
export const pointerMoved = (event: { movementX: number; movementY: number }) => event.movementX !== 0 || event.movementY !== 0;

/** id der Fußzeile; `aria-controls` des steuernden Felds nennt sie neben der Liste */
export const actionsId = (listId: string) => `${listId}-actions`;

/**
 * Die Zeile `id` in den sichtbaren Teil der Liste rollen, nur in der Liste. `scrollIntoView` rollte auch das Fenster, damit
 * die Zeile unter dem Seitenkopf steht (`scroll-padding`), obwohl die Liste im Top-Layer am Feld hängt: Die Seite spränge.
 * Aktionen der Fußzeile rollen nicht mit, sie stehen immer da.
 */
export function scrollRowIntoList(id: string) {
  const row = document.getElementById(id);
  const list = row?.closest<HTMLElement>('[role="listbox"]');
  if (!row || !list) return;
  const edges = (row.closest(".combobox-option") ?? row).getBoundingClientRect();
  const area = list.getBoundingClientRect();
  if (edges.top < area.top) list.scrollTop -= area.top - edges.top;
  else if (edges.bottom > area.bottom) list.scrollTop += edges.bottom - area.bottom;
}

/** Die Zeilen für `listStep`: erst die Optionen, dann die Aktionen der Fußzeile */
export const rowsWithActions = (items: readonly OptionItem[], actions: readonly OptionAction[]): Row[] => [
  ...rowsOf(items),
  ...actions.map((action) => ({ key: action.key, label: action.label, disabled: false, action: true as const })),
];

/** Nimmt die Liste selbst den Fokus: ihr Ref und ihre Tasten; `aria-activedescendant` folgt `active` */
export interface ListControl {
  ref: Ref<HTMLDivElement>;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
}

/** Einträge unter einer Überschrift; ohne `title` stehen sie ohne Gruppe in der Liste */
export interface OptionGroup {
  key: string;
  title?: string;
  items: OptionItem[];
}

/** Was eine eigene Darstellung über den Eintrag erfährt */
export interface OptionRenderState {
  active: boolean;
}

/** id einer Zeile der Liste, für aria-activedescendant */
export const optionId = (listId: string, row: number) => `${listId}-${row}`;

/** Alle Einträge in der Reihenfolge der Liste; Pfeiltasten und `active` zählen über die Gruppen hinweg */
export const allItems = (groups: readonly OptionGroup[]) => groups.flatMap((group) => group.items);

/** Die Einträge, wie die Logik in `lib/option-list.ts` sie braucht */
export const rowsOf = (items: readonly OptionItem[]): Row[] =>
  items.map((item) => ({ key: item.key, label: item.label, disabled: Boolean(item.disabledReason) }));

/**
 * Zustand einer Liste, die ein Knopf oder ein Feld steuert: offen, aktiver Eintrag, Probe und Übernahme
 * (`listStep`). `onPreview` bekommt den Eintrag, auf dem Pfeiltasten oder Maus stehen, und null, wenn wieder der
 * gewählte Wert gilt: nach der Wahl, mit Esc und wenn die Liste ohne Wahl schließt. `keepOpen` lässt die Liste nach
 * der Wahl offen, etwa um mehrere Farben nacheinander anzusehen. `onAction` bekommt die ausgelöste Aktion der Fußzeile.
 */
export function useOptionList({
  rows,
  selected,
  keepOpen = false,
  onSelect,
  onPreview,
  onAction,
}: {
  rows: readonly Row[];
  /** Index des gewählten Eintrags, -1 ohne */
  selected: number;
  keepOpen?: boolean;
  onSelect: (key: string) => void;
  onPreview?: ((key: string | null) => void) | undefined;
  onAction?: ((key: string) => void) | undefined;
}) {
  const [state, setState] = useState<ListState>({ open: false, active: -1 });
  // Mehrere Schritte in einem Ereignis (öffnen, dann springen) sehen so den Stand des vorigen
  const stateRef = useRef(state);
  function step(event: ListEvent) {
    const result = listStep(stateRef.current, event, { rows, selected, keepOpen });
    stateRef.current = result.state;
    setState(result.state);
    if (result.selected !== undefined) onSelect(result.selected);
    if (result.preview !== undefined) onPreview?.(result.preview);
    if (result.triggered !== undefined) onAction?.(result.triggered);
  }
  return { ...state, step };
}

/**
 * Die aufgeklappte Liste, die Combobox und Auswahl teilen: Einträge in Gruppen mit Überschrift, Haken am gewählten,
 * gesperrte mit Grund, Hinweise und eine Fußzeile mit Aktionen. Der Fokus bleibt im steuernden Feld oder Knopf, das
 * `aria-activedescendant` auf `optionId(id, active)` setzt; ein Klick in die Liste nimmt ihm den Fokus nicht.
 *
 * `renderLabel` zeichnet den Namen eines Eintrags selbst, Höhe, Hervorhebung, Haken, Beschreibung und Grund bleiben hier; gibt
 * es `undefined` zurück, gilt die Vorgabe (Bezeichnung und `meta`). Die Aktionen stehen in der Fußzeile, einer eigenen
 * Gruppe „Aktionen“ unter der Liste, keine Optionen: Enter nach einer Suche übernimmt so immer einen Treffer und legt nie
 * etwas an. Sie zählen als Zeilen nach den Optionen (`optionId(id, options + k)`), Pfeiltasten erreichen sie.
 *
 * Am Desktop liegt sie als Popover in der obersten Ebene am Feld (`useTopLayer`); in einem `OptionSheet` am Handy steht sie
 * im Blatt, ohne Popover, und misst nichts.
 *
 * Mit `chunk` zeichnet die Liste ihre Optionen stückweise: erst so viele, dann je ein Stück mehr, wenn sie ans Ende
 * gerollt wird, und immer bis zur aktiven. Jede Option nennt dann ihre Stelle in der Gruppe (`aria-posinset`,
 * `aria-setsize`), damit ein Screenreader die ganze Zahl ansagt, nicht nur die gezeichnete.
 */
export function OptionList({
  id,
  label,
  labelledBy,
  groups,
  active,
  onSelect,
  onHover,
  renderLabel,
  checkmark = false,
  keyboard = false,
  empty,
  notes,
  actions = [],
  control,
  chunk,
  className,
  onOutOfView,
  multiselectable = false,
}: {
  /** id der Liste; die Zeilen heißen `optionId(id, row)` */
  id: string;
  /** Name der Liste, wenn `labelledBy` fehlt */
  label?: string;
  labelledBy?: string;
  groups: readonly OptionGroup[];
  active: number;
  onSelect: (row: number) => void;
  /** Die Maus bewegt sich über eine Zeile; ohne zeigt nur :hover die Zeile */
  onHover?: (row: number) => void;
  renderLabel?: (item: OptionItem, state: OptionRenderState) => ReactNode | undefined;
  /** Haken am gewählten Eintrag */
  checkmark?: boolean;
  /** Steht statt der Liste, wenn sie leer ist */
  empty?: ReactNode;
  /** Unter der Liste, etwa „50 von 120 Treffern“ */
  notes?: ReactNode;
  actions?: readonly OptionAction[];
  /** Die Tastatur hat den aktiven Eintrag angesteuert: Er trägt dann den Fokusring, mit der Maus nur die Tönung */
  keyboard?: boolean;
  /** Die Liste selbst nimmt den Fokus, etwa im Blatt der Auswahl, wo der Knopf dahinter liegt: Tasten und aktive Zeile */
  control?: ListControl;
  /** Zeilen je Stück; ohne zeichnet die Liste alle auf einmal */
  chunk?: number;
  className?: string;
  /**
   * Das Feld ist ganz aus dem Bild gerollt, etwa aus dem Formular eines Dialogs: Der Aufrufer schließt die Liste. Nur
   * ausgeblendet ließe sie sich weiter bedienen, und Tab übernähme einen Treffer, den niemand sieht
   */
  onOutOfView: () => void;
  /**
   * Mehrere Einträge gewählt (`MultiCombobox`): `aria-multiselectable`, und `aria-selected` sagt nach APG, ob ein Eintrag
   * gewählt ist, nicht, auf welchem man steht; das zeigt `aria-activedescendant`
   */
  multiselectable?: boolean;
}) {
  const count = allItems(groups).length;
  const [until, setUntil] = useState(chunk ?? Number.POSITIVE_INFINITY);
  // Pfeiltasten und Pos1/Ende springen über das Gezeichnete hinaus: bis zur aktiven Option mitzeichnen
  const visible = Math.max(until, active < count ? active + 1 : 0);
  const loadMoreOnScroll = (event: UIEvent<HTMLElement>) => {
    const list = event.currentTarget;
    if (chunk && visible < count && list.scrollTop + list.clientHeight >= list.scrollHeight - 200) setUntil(visible + chunk);
  };
  let row = 0;
  const renderItem = (item: OptionItem, place: number, group: readonly OptionItem[]) => {
    const index = row++;
    if (index >= visible) return null;
    return (
      <OptionRow
        key={item.key}
        rowId={optionId(id, index)}
        item={item}
        place={chunk ? { posinset: place + 1, setsize: group.length } : undefined}
        active={index === active}
        checkmark={checkmark}
        multiselectable={multiselectable}
        renderLabel={renderLabel}
        onSelect={() => onSelect(index)}
        onHover={onHover && index !== active ? () => onHover(index) : undefined}
      />
    );
  };
  const isEmpty = groups.every((group) => group.items.length === 0);
  const inSheet = useContext(InSheet);
  // Im Blatt am Handy steht die Liste im Dialog, ohne Popover und ohne eigene Lage
  const ref = useTopLayer(onOutOfView, !inSheet);
  return (
    // Ein Klick in die Liste nimmt dem Feld nicht den Fokus, sonst schlösse sie vor dem Klick
    <div
      ref={ref}
      popover={inSheet ? undefined : "manual"}
      className={["combobox-popup", inSheet && "in-sheet", checkmark && "option-list-with-check", keyboard && "option-list-keyboard", className]
        .filter(Boolean)
        .join(" ")}
      onMouseDown={(event) => event.preventDefault()}
    >
      {isEmpty ? (
        empty
      ) : (
        <div
          id={id}
          ref={control?.ref}
          role="listbox"
          aria-label={labelledBy ? undefined : label}
          aria-labelledby={labelledBy}
          aria-multiselectable={multiselectable || undefined}
          tabIndex={control ? 0 : undefined}
          aria-activedescendant={control && active >= 0 ? optionId(id, active) : undefined}
          onKeyDown={control?.onKeyDown}
          onScroll={chunk ? loadMoreOnScroll : undefined}
        >
          {groups.map((group) => {
            // Eine Gruppe, von der noch nichts gezeichnet ist, fehlt samt Überschrift
            if (row >= visible) {
              row += group.items.length;
              return null;
            }
            return group.title ? (
              <div key={group.key} role="group" aria-labelledby={`${id}-${group.key}`} className="option-list-group">
                <div id={`${id}-${group.key}`} role="presentation" className="option-list-title">
                  {group.title}
                </div>
                {group.items.map(renderItem)}
              </div>
            ) : (
              group.items.map(renderItem)
            );
          })}
        </div>
      )}
      {notes}
      <OptionActions
        groupId={actionsId(id)}
        rowId={(index) => optionId(id, index)}
        actions={actions}
        first={count}
        active={active}
        onSelect={onSelect}
        // Wie die Zeilen: ein mousemove ohne Bewegung (Safari nach dem Rollen) zählt nicht
        onHover={onHover && ((index, event) => pointerMoved(event) && onHover(index))}
      />
    </div>
  );
}

/**
 * Eine Zeile der Liste. Ohne Beschreibung und Grund ist sie selbst die Option, ihr Text der Name (so in der Combobox).
 * Mit Beschreibung oder Grund ist die Option nur die Bezeichnung; Beschreibung und Grund stehen daneben in der Zeile
 * (`role="none"`) und gehören per aria-describedby dazu. So ist der sichtbare Text der Option ihr ganzer Name (WCAG
 * 2.5.3, axe label-content-name-mismatch), und nichts aus Beschreibung oder Grund steckt in der Option (axe nested-interactive).
 */
export function OptionRow({
  rowId,
  item,
  place,
  active,
  checkmark,
  multiselectable = false,
  renderLabel,
  onSelect,
  onHover,
}: {
  rowId: string;
  item: OptionItem;
  /** Stelle in der Gruppe, wenn die Liste nur einen Teil zeichnet */
  place?: { posinset: number; setsize: number } | undefined;
  active: boolean;
  checkmark: boolean;
  multiselectable?: boolean;
  renderLabel: ((item: OptionItem, state: OptionRenderState) => ReactNode | undefined) | undefined;
  onSelect: () => void;
  onHover: (() => void) | undefined;
}) {
  const ids = { description: `${rowId}-description`, reason: `${rowId}-reason` };
  const separate = item.description != null || item.disabledReason != null;
  const custom = renderLabel?.(item, { active });
  const name =
    custom !== undefined ? (
      custom
    ) : (
      <>
        <span>{item.label}</span>
        {item.meta != null && <span className="combobox-meta">{item.meta}</span>}
      </>
    );
  const option = {
    id: rowId,
    role: "option",
    tabIndex: -1,
    // APG: In der Einfachauswahl trägt aria-selected der Eintrag, auf dem man steht; den übernommenen Wert zeigen Haken und
    // Fettdruck (selected). In der Mehrfachauswahl sagt es, ob er gewählt ist
    "aria-selected": multiselectable ? Boolean(item.selected) : active,
    "aria-disabled": item.disabledReason != null ? true : undefined,
    "aria-posinset": place?.posinset,
    "aria-setsize": place?.setsize,
    "aria-describedby": [item.description != null && ids.description, item.disabledReason != null && ids.reason].filter(Boolean).join(" ") || undefined,
  } as const;
  const row = {
    className: ["combobox-option", active && "active", item.selected && "selected", item.disabledReason != null && "disabled", item.className]
      .filter(Boolean)
      .join(" "),
    onClick: onSelect,
    onMouseMove: onHover && ((event: MouseEvent) => pointerMoved(event) && onHover()),
  };
  const checkIcon = checkmark && item.selected && (
    <span className="option-list-check">
      <Icon name="check" size={16} />
    </span>
  );
  if (!separate) {
    return (
      <div {...option} {...row}>
        {name}
        {checkIcon}
      </div>
    );
  }
  return (
    <div role="none" {...row}>
      <div {...option} className="option-list-name">
        {name}
      </div>
      {item.description != null && (
        <span id={ids.description} className="option-list-description">
          {item.description}
        </span>
      )}
      {item.disabledReason != null && (
        // Eigene Zeile mit Symbol davor, damit der graue Grund nicht wie ein Teil der Beschreibung wirkt
        <span id={ids.reason} className="option-list-reason">
          <span className="option-list-reason-icon">
            <Icon name="info" size={14} />
          </span>
          <span>
            {/* Der Screenreader liest den Grund so als Hinweis, nicht nahtlos hinter der Beschreibung; ein aria-label am
                Symbol käme nicht in jedem Browser in die Beschreibung aus aria-describedby */}
            <span className="visually-hidden">Hinweis: </span>
            {item.disabledReason}
          </span>
        </span>
      )}
      {checkIcon}
    </div>
  );
}
