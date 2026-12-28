import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";
import type { ComboboxOption, SearchResult } from "../lib/combobox.ts";
import { useComboboxList } from "../lib/use-combobox-list.ts";
import { useLabelClick } from "../lib/use-label-click.ts";
import { FieldEnd, fieldEndStyle } from "./FieldEnd.tsx";
import { fieldNameOf, OptionSheet, useSheet } from "./OptionSheet.tsx";
import {
  actionsId,
  type OptionAction,
  type OptionGroup,
  type OptionItem,
  type OptionRenderState,
  OptionList,
  optionId,
  scrollRowIntoList,
} from "./OptionList.tsx";

export type { ComboboxOption } from "../lib/combobox.ts";

/**
 * Eingabefeld mit Trefferliste nach dem WAI-ARIA-Muster „Editable Combobox With List Autocomplete“
 * (https://www.w3.org/WAI/ARIA/apg/patterns/combobox/): Der Fokus bleibt im Feld, aria-activedescendant zeigt den
 * Eintrag. Pfeile bewegen, Enter übernimmt, Escape schließt.
 *
 * Aktionen wie „Neuen Kunden anlegen“ stehen in der Fußzeile, nicht unter den Treffern: Pfeil runter vom letzten Treffer
 * (oder Pfeil hoch vom ersten) erreicht sie, Enter oder Klick lösen sie aus, Tab nie. Pos1, Ende und Bild auf/ab bleiben
 * beim Feld und bewegen die Einfügemarke.
 *
 * Ein Klick zeigt die Liste. Zwei Arten: Ohne freeText ist es eine Auswahl, der erste Treffer einer Suche ist aktiv. Mit freeText
 * bleibt der getippte Text gültig; ein Eintrag zählt nur, wenn er gewählt wird. Tab übernimmt nur mit commitOnTab: wo die
 * Auswahl ein Feld füllt, nicht wo sie etwas auslöst wie eine neue Position.
 *
 * Gesucht wird nur bei offener Liste (search), denn der Editor rendert bei jedem Tastendruck alle Positionen neu.
 *
 * Am Handy (`useSheet`) ist das Feld nur der Auslöser: Ein Tipp öffnet ein Blatt mit dem Suchfeld oben und den Treffern
 * darunter (`OptionSheet`); das Suchfeld ist dann die Combobox, das Feld bleibt ohne Tastatur (`inputMode="none"`).
 */
type ComboboxProps<T> = {
  id?: string;
  /** Zugänglicher Name, wenn kein <label htmlFor> zum Feld gehört */
  label?: string;
  value: string;
  onInput: (text: string) => void;
  search: () => SearchResult<T>;
  describe: (item: T) => ComboboxOption;
  onPick: (item: T) => void;
  /** Aktionen in der Fußzeile, etwa etwas Neues anlegen */
  actions?: readonly OptionAction[];
  /** Name eines Treffers selbst zeichnen (OptionList), etwa mit hervorgehobenem Suchtext */
  renderLabel?: (item: OptionItem, state: OptionRenderState) => ReactNode | undefined;
  /** Steht statt der Treffer, wenn keiner passt; null: kein Satz, etwa wenn nichts gesucht ist und die Fußzeile genügt */
  noHits?: string | null;
  /** Zeilen je Stück, wenn die Liste lang sein kann (OptionList) */
  chunk?: number;
  freeText?: boolean;
  commitOnTab?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  required?: boolean;
  /** Name des Feldes, unter dem ein Fehler vom Server es findet (Editor: `fokussiere`) */
  name?: string;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  className?: string;
  onBlur?: () => void;
  /** Taste, die die Liste nicht selbst verbraucht hat, etwa Enter bei geschlossener Liste, bevor es das Formular abschickt */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  /** Symbolknöpfe im Feld vor dem Pfeil (`FieldIcon`) */
  icons?: ReactNode[];
  /** Tastatur am Handy, etwa `decimal` für einen Steuersatz */
  inputMode?: "text" | "decimal" | "numeric";
};

export function Combobox<T>(props: ComboboxProps<T>) {
  const { id, name, label, value, placeholder, inputMode, disabled = false, required = false, freeText = false, className = "", icons = [], onBlur } = props;
  const model = useCombobox(props);
  const { sheet, field, sheetId, activeId, controls, list, fromLabelClick, describedBy, invalid } = model;
  const { open, expanded } = list;

  return (
    <div className={`combobox${className ? ` ${className}` : ""}`} style={fieldEndStyle(icons)}>
      <input
        id={id}
        name={name}
        role="combobox"
        aria-label={label}
        ref={field}
        aria-autocomplete={sheet ? undefined : "list"}
        aria-haspopup={sheet ? "dialog" : undefined}
        aria-expanded={sheet ? open : expanded}
        aria-controls={sheet ? (open ? sheetId : undefined) : controls}
        aria-activedescendant={sheet ? undefined : activeId}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        autoFocus={props.autoFocus}
        autoComplete="off"
        // Am Handy tippt man im Blatt; das Feld öffnet keine Tastatur. inputMode statt readOnly, sonst sagte der Screenreader
        // „schreibgeschützt“; Zeichen leitet onSheetFieldKey ins Blatt
        inputMode={sheet ? "none" : inputMode}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        required={required}
        onChange={list.onType}
        onKeyDown={sheet ? list.onSheetFieldKey : list.onKeyDown}
        onMouseDown={list.pressedInField}
        onClick={(event) => {
          const fromField = list.clickFromField();
          const fromLabel = fromLabelClick.current;
          fromLabelClick.current = false;
          // Am Desktop öffnet nur ein Klick ins Feld, sonst tippt man. Im Blatt öffnet jeder Klick außer dem aufs Label, auch
          // die Standardaktion eines Screenreaders (TalkBack) ohne Maustaste: Das Feld öffnet keine Tastatur zum Tippen
          if (open || (sheet ? fromLabel : !fromField)) return;
          list.openList();
          // Im Klick, nicht beim Fokus: Sonst setzt der Browser die Einfügemarke gleich wieder und die Markierung ist weg.
          // Freier Text bleibt unmarkiert, ein Klick dort heißt meist: an dieser Stelle weiterschreiben
          if (!freeText && !sheet) event.currentTarget.select();
        }}
        onBlur={() => {
          // Der Fokus geht ins Blatt; wirklich verlassen wird das Feld erst danach
          if (sheet && open) return;
          list.close();
          onBlur?.();
        }}
      />
      <FieldEnd icons={icons} />
      {list.popup && (sheet ? <ComboboxSheet model={model} /> : <ComboboxPopup model={model} />)}
    </div>
  );
}

function useCombobox<T>({
  id,
  label,
  value,
  onInput,
  search,
  describe,
  onPick,
  actions = [],
  renderLabel,
  noHits = "Keine Treffer",
  chunk,
  freeText = false,
  commitOnTab = false,
  placeholder,
  "aria-describedby": describedBy,
  "aria-invalid": invalid = false,
  onBlur,
  onKeyDown: afterKey,
  inputMode,
}: ComboboxProps<T>) {
  const listId = useId();
  const sheetId = useId();
  const sheet = useSheet();
  const field = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const fromLabelClick = useLabelClick(id);
  const list = useComboboxList({ sheet, value, onInput, search, describe, onPick, actions, freeText, commitOnTab, afterKey, onBlur });
  const { open, active, expanded, options, visibleActions } = list;
  // Auch die Startzeile beim Öffnen, etwa der gewählte Kontakt weit unten in A bis Z
  useActiveRowInView(listId, open && active >= 0 ? active : null, sheet);

  const fieldName = open ? fieldNameOf(id, label) : "";
  const activeId = expanded && active >= 0 ? optionId(listId, active) : undefined;
  return {
    list,
    field,
    fromLabelClick,
    sheet,
    sheetId,
    listId,
    fieldName,
    searchRef,
    value,
    activeId,
    inputMode,
    describedBy,
    invalid,
    renderLabel,
    chunk,
    controls: expanded ? listIds(listId, options.length, visibleActions.length) : undefined,
    placeholder: placeholder ?? (freeText ? `${fieldName} eingeben oder wählen` : "Suchen"),
    selectOnFocus: !freeText && !list.typed,
    // Bei freier Eingabe gilt der Text auch ohne Treffer. Dann genügt eine Aktion oder das Suchfeld im Blatt.
    noHits: freeText && (sheet || visibleActions.length > 0) ? null : noHits,
  };
}

type ComboboxModel = ReturnType<typeof useCombobox>;

/** Das Blatt der Combobox am Handy: oben das Suchfeld, das dort die Combobox ist; das Feld auf der Seite öffnet es nur */
function ComboboxSheet({ model }: { model: ComboboxModel }) {
  const { sheetId, fieldName, searchRef, field, controls, activeId, value, placeholder, inputMode, describedBy, invalid, selectOnFocus, list } = model;
  const header = (
    <input
      ref={searchRef}
      type="text"
      inputMode={inputMode ?? "search"}
      role="combobox"
      className="option-sheet-search"
      aria-label={`${fieldName} suchen`}
      aria-autocomplete="list"
      aria-expanded={controls !== undefined}
      aria-controls={controls}
      aria-activedescendant={activeId}
      aria-describedby={describedBy}
      aria-invalid={invalid || undefined}
      autoComplete="off"
      enterKeyHint="done"
      value={value}
      placeholder={placeholder}
      onChange={list.onType}
      onKeyDown={list.onKeyDown}
      onFocus={(event) => {
        const searchField = event.currentTarget;
        if (selectOnFocus) searchField.select();
        else searchField.setSelectionRange(searchField.value.length, searchField.value.length);
      }}
    />
  );
  return (
    <OptionSheet id={sheetId} title={fieldName} withSearch header={header} initialFocus={searchRef} returnFocus={field} onClose={list.cancel}>
      <ComboboxPopup model={model} />
    </OptionSheet>
  );
}

/** ids für `aria-controls`: die Liste, wenn sie Treffer hat, und die Fußzeile, wenn sie Aktionen hat */
const listIds = (listId: string, options: number, actions: number) => [options > 0 && listId, actions > 0 && actionsId(listId)].filter(Boolean).join(" ");

/**
 * Die mit den Pfeilen gewählte Zeile in den sichtbaren Teil der Liste rollen; nach dem Zeichnen, denn eine Zeile weiter
 * unten zeichnet die Liste erst, wenn sie aktiv ist. Auch beim Wechsel zwischen Popover und Blatt: Die Liste hängt neu
 */
function useActiveRowInView(listId: string, row: number | null, sheet: boolean) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheet löst das Rollen neu aus, die Liste hängt nach dem Wechsel neu
  useEffect(() => {
    if (row !== null) scrollRowIntoList(optionId(listId, row));
  }, [listId, row, sheet]);
}

/** Die aufgeklappte Liste: Treffer, wo gewünscht unter Überschriften, Hinweise, die Ansage der Trefferzahl und die Aktionen */
function ComboboxPopup({ model }: { model: ComboboxModel }) {
  const { listId, sheet, renderLabel, noHits, chunk } = model;
  const { options, selectedRow, groups, visibleActions, active, total, keyboard, commit, close, typed } = model.list;
  const items: OptionItem[] = options.map((option, row) => ({
    key: option.key,
    label: option.label,
    meta: option.meta,
    description: option.description,
    selected: row === selectedRow,
    ...(option.className ? { className: option.className } : {}),
  }));
  return (
    <OptionList
      id={listId}
      label="Treffer"
      groups={toOptionGroups(items, groups)}
      active={active}
      keyboard={keyboard}
      onSelect={commit}
      checkmark={sheet}
      renderLabel={renderLabel}
      empty={noHits && <p className="combobox-note">{noHits}</p>}
      actions={visibleActions}
      chunk={chunk}
      onOutOfView={close}
      notes={
        <>
          {total > options.length && (
            <p className="combobox-note">
              {count(options.length)} von {count(total)} Treffern. Weiter tippen grenzt die Liste ein.
            </p>
          )}
          <span role="status" className="visually-hidden">
            {typed && `${count(total)} Treffer`}
          </span>
        </>
      }
    />
  );
}

/** Zahl mit Tausenderpunkt: „1.200 Treffer“ */
const count = (value: number) => value.toLocaleString("de-DE");

/** Die Treffer unter den Überschriften aus der Suche; ohne Überschriften eine Gruppe ohne Titel */
function toOptionGroups(items: OptionItem[], groups: SearchResult<unknown>["groups"]): OptionGroup[] {
  if (!groups || groups.length === 0) return [{ key: "hits", items }];
  let from = 0;
  return groups.map((group, index) => {
    const part = items.slice(from, from + group.count);
    from += group.count;
    return { key: `g${index}`, title: group.title, items: part };
  });
}
