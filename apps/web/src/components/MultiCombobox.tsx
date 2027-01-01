import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useRef, useState } from "react";
import { isChosen, type MultiChange, type MultiEntry, toggleEntry } from "../lib/multi-combobox.ts";
import { useComboboxList } from "../lib/use-combobox-list.ts";
import { useLabelClick } from "../lib/use-label-click.ts";
import { Icon } from "./Icon.tsx";
import { fieldNameOf, OptionSheet, useSheet } from "./OptionSheet.tsx";
import { actionsId, type OptionAction, OptionList, optionId } from "./OptionList.tsx";

/** Was das Feld über seine Einträge sagt; die Hülle kennt die Art der Einträge */
export interface MultiTexts {
  /** Name der Einträge für die Liste, wenn das Feld keinen Feldnamen hat */
  name: string;
  /** Aktion der Fußzeile, die den getippten Eintrag anlegt */
  create: (label: string) => string;
  /** Name des × an einer Pille */
  remove: (label: string) => string;
  /** Ansage für den Screenreader nach jeder Änderung */
  announce: (label: string, change: MultiChange) => string;
}

interface MultiComboboxProps {
  id?: string;
  "aria-describedby"?: string | undefined;
  texts: MultiTexts;
  placeholder: string;
  value: readonly MultiEntry[];
  onChange: (value: MultiEntry[]) => void;
  /** Die Einträge zum Suchtext in der Reihenfolge der Liste */
  search: (query: string) => MultiEntry[];
  /** Neuer Eintrag zum Suchtext, null: so geht keiner; ohne legt das Feld nichts an */
  createEntry?: ((query: string) => MultiEntry | null) | undefined;
  /** Satz statt der Liste, wenn nichts passt und nichts anzulegen ist */
  noHits: (query: string) => string;
}

/**
 * Combobox für mehrere Einträge (DESIGN.md › Felder): Die gewählten stehen als Pillen vor der Einfügemarke, jede mit ×; das
 * Feld wächst in die Höhe. Getippt wird ein Suchtext, die Liste darunter (`OptionList`, Mehrfachauswahl mit Haken) schaltet
 * mit Klick oder Enter an und aus, bleibt offen und leert den Suchtext. Mit `createEntry` legt Enter ohne Treffer den
 * getippten Eintrag an (Ausnahme von der Regel der Fußzeile), ebenso die Aktion in der Fußzeile. Rücktaste im leeren
 * Suchtext entfernt die letzte Pille. Am Handy öffnet das Feld ein Blatt mit Suche, Haken und „Fertig“.
 *
 * Was die Einträge sind und wie sie heißen dürfen, weiß die Hülle, etwa `TagCombobox`.
 */
export function MultiCombobox(props: MultiComboboxProps) {
  const { id, texts, value, placeholder, createEntry, noHits, "aria-describedby": describedBy } = props;
  const picker = useMultiCombobox(props);
  const { list, sheet, field } = picker;
  const fromLabelClick = useLabelClick(id);
  const chosenId = useId();
  const fieldName = list.open ? fieldNameOf(id, undefined) : "";
  const describedByAll = [value.length > 0 && chosenId, describedBy].filter(Boolean).join(" ") || undefined;

  const popup = (
    <OptionList
      id={picker.listId}
      label={`${fieldName || texts.name} Einträge`}
      groups={[{ key: "treffer", items: picker.hits.map((entry) => ({ ...entry, selected: isChosen(value, entry) })) }]}
      active={list.active}
      keyboard={list.keyboard}
      onSelect={list.commit}
      checkmark
      multiselectable
      actions={list.visibleActions}
      onOutOfView={list.close}
      // Die Fußzeile bietet das Anlegen an; ein Satz darüber wiederholte sie nur
      empty={picker.create ? null : <p className="combobox-note">{noHits(picker.query)}</p>}
    />
  );

  return (
    // Ein Druck auf die Fläche neben den Pillen fokussiert die Eingabe und öffnet die Liste wie ein Klick ins Feld; nur
    // für die Maus, die Tastatur erreicht die Eingabe selbst
    <div
      className="multi-combobox combobox"
      onMouseDown={(event: MouseEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget || field.current?.matches(":disabled")) return;
        event.preventDefault();
        field.current?.focus();
        if (!list.open) list.openList();
      }}
    >
      <Pills value={value} texts={texts} remove={picker.remove} />
      <span className="multi-combobox-input">
        <input
          id={id}
          ref={field}
          role="combobox"
          aria-autocomplete={sheet ? undefined : "list"}
          aria-haspopup={sheet ? "dialog" : undefined}
          aria-expanded={sheet ? list.open : list.expanded}
          aria-controls={sheet ? (list.open ? picker.sheetId : undefined) : picker.controls}
          aria-activedescendant={sheet ? undefined : picker.activeId}
          aria-describedby={describedByAll}
          autoComplete="off"
          inputMode={sheet ? "none" : undefined}
          enterKeyHint={createEntry ? "enter" : "search"}
          value={sheet ? "" : picker.query}
          placeholder={value.length > 0 ? undefined : placeholder}
          onChange={list.onType}
          onKeyDown={sheet ? (event) => (event.key === "Backspace" ? picker.onKey(event) : list.onSheetFieldKey(event)) : picker.onKey}
          onMouseDown={list.pressedInField}
          onClick={() => {
            const fromField = list.clickFromField();
            const fromLabel = fromLabelClick.current;
            fromLabelClick.current = false;
            if (list.open || (sheet ? fromLabel : !fromField)) return;
            list.openList();
          }}
          onBlur={() => {
            if (sheet && list.open) return;
            list.close();
            picker.setQuery("");
          }}
        />
      </span>
      {value.length > 0 && (
        <span id={chosenId} className="visually-hidden">
          Gewählt: {value.map((entry) => entry.label).join(", ")}. Rücktaste entfernt den letzten.
        </span>
      )}
      <span role="status" className="visually-hidden">
        {picker.message}
      </span>
      {list.popup &&
        (sheet ? (
          <MultiSheet picker={picker} title={fieldName} placeholder={createEntry ? "Suchen oder neu anlegen" : "Suchen"}>
            {popup}
          </MultiSheet>
        ) : (
          popup
        ))}
    </div>
  );
}

/** Zustand und Tasten des Felds; die Darstellung steht in `MultiCombobox` */
function useMultiCombobox({ texts, value, onChange, search, createEntry }: MultiComboboxProps) {
  const [query, setQuery] = useState("");
  /** Letzte Ansage für den Screenreader, auch bei geschlossener Liste (Backspace, ×) */
  const [message, setMessage] = useState("");
  const sheet = useSheet();
  const listId = useId();
  const sheetId = useId();
  const field = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const hits = search(query);
  const create = createEntry?.(query) ?? null;

  function toggle(entry: MultiEntry) {
    setMessage(texts.announce(entry.label, isChosen(value, entry) ? "removed" : "added"));
    onChange(toggleEntry(value, entry));
    setQuery("");
  }

  function add(entry: MultiEntry) {
    setMessage(texts.announce(entry.label, "created"));
    onChange([...value, entry]);
    setQuery("");
  }

  const actions: OptionAction[] = create ? [{ key: "anlegen", label: texts.create(create.label), icon: "plus", run: () => add(create) }] : [];
  const list = useComboboxList<MultiEntry>({
    sheet,
    value: query,
    onInput: setQuery,
    search: () => ({ hits, total: hits.length }),
    // Kein Eintrag ist „der gewählte“: Sonst stünde nach dem Öffnen der erste mit Haken aktiv, und Enter wählte ihn ab
    describe: (entry) => entry,
    onPick: toggle,
    actions,
    freeText: false,
    commitOnTab: false,
    keepOpen: true,
    afterKey: undefined,
    onBlur: () => setQuery(""),
  });
  /** Passt kein Eintrag zum getippten Text, legt ihn an; wie Enter */
  const createTyped = () => {
    // Gegen die Treffer, nicht die Zeilen: Nach Esc ist die Liste zu und hat keine
    if (!create || hits.length > 0) return false;
    add(create);
    return true;
  };

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    // Enter ohne passenden Treffer legt an; mit Treffern übernimmt Enter den aktiven wie in jeder Combobox
    if (event.key === "Enter" && createTyped()) {
      event.preventDefault();
      return;
    }
    if (event.key === "Backspace" && query === "" && value.length > 0 && !event.repeat) {
      event.preventDefault();
      toggle(value.at(-1)!);
      return;
    }
    list.onKeyDown(event);
  }

  function remove(entry: MultiEntry) {
    setMessage(texts.announce(entry.label, "removed"));
    onChange(toggleEntry(value, entry));
    field.current?.focus();
  }

  const controls = list.expanded
    ? [list.options.length > 0 && listId, list.visibleActions.length > 0 && actionsId(listId)].filter(Boolean).join(" ")
    : undefined;
  const activeId = list.expanded && list.active >= 0 ? optionId(listId, list.active) : undefined;
  return { query, setQuery, message, sheet, listId, sheetId, field, searchRef, hits, create, list, onKey, remove, createTyped, controls, activeId };
}

type Picker = ReturnType<typeof useMultiCombobox>;

/** Die gewählten Einträge im Feld, je mit ×; eigene Hülle (display: contents), sonst hinge der Abgleich die Eingabe um und sie verlöre den Fokus */
function Pills({ value, texts, remove }: { value: readonly MultiEntry[]; texts: MultiTexts; remove: (entry: MultiEntry) => void }) {
  return (
    <span className="multi-combobox-tags">
      {value.map((entry) => (
        <span key={entry.key} className="tag">
          <span className="tag-text">{entry.label}</span>
          <button type="button" className="tag-remove" aria-label={texts.remove(entry.label)} tabIndex={-1} onClick={() => remove(entry)}>
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
    </span>
  );
}

/** Blatt am Handy: Suche oben, Liste mit Haken, „Fertig“ unten; „Fertig“ legt einen getippten neuen Eintrag an wie Enter */
function MultiSheet({ picker, title, placeholder, children }: { picker: Picker; title: string; placeholder: string; children: ReactNode }) {
  const { list } = picker;
  return (
    <OptionSheet
      id={picker.sheetId}
      title={title}
      withSearch
      header={
        <input
          ref={picker.searchRef}
          type="text"
          inputMode="search"
          role="combobox"
          className="option-sheet-search"
          aria-label={`${title} suchen`}
          aria-autocomplete="list"
          aria-expanded={picker.controls !== undefined}
          aria-controls={picker.controls}
          aria-activedescendant={picker.activeId}
          autoComplete="off"
          enterKeyHint="done"
          value={picker.query}
          placeholder={placeholder}
          onChange={list.onType}
          onKeyDown={picker.onKey}
        />
      }
      footer={
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            picker.createTyped();
            list.close();
          }}
        >
          Fertig
        </button>
      }
      initialFocus={picker.searchRef}
      returnFocus={picker.field}
      onClose={list.cancel}
    >
      {children}
    </OptionSheet>
  );
}
