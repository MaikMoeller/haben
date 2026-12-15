import { ITEM_NUMBER_MAX } from "@haben/core";
import type { CSSProperties } from "react";
import { unitOptions } from "../lib/units.ts";
import { ArticleCombobox, type ArticleOption } from "./ArticleCombobox.tsx";
import { ComboField } from "./ComboField.tsx";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import { Select } from "./Select.tsx";

// Felder einer Position, die Rechnung, Angebot, Auftragsbestätigung, Serienrechnung und freier Lieferschein teilen (#390).
// `cell`: als Zelle der Positionszeile im Rechnungseditor (`.line-cell`), sonst als Feld im Formularraster

/** Artikelnummer, optional; der Name „Art.-Nr.“ steht darüber wie im Beleg (#355) */
export function ItemNumberField(props: { lineNumber: string; value: string; cell?: boolean; onChange: (value: string) => void }) {
  return (
    <Field className={props.cell ? "line-cell" : undefined} label="Art.-Nr.">
      {(control) => (
        <input
          {...control}
          className={props.cell ? "line-item" : undefined}
          aria-label={`Artikelnummer Position ${props.lineNumber} (optional)`}
          value={props.value}
          maxLength={ITEM_NUMBER_MAX}
          autoComplete="off"
          onChange={(e) => props.onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/**
 * Bezeichnung mit Artikelsuche. Ohne `articles` (kein Katalog) ein einfaches Feld. `onCreate` bietet „Als Artikel anlegen“
 * an, wo der Editor das kann
 */
export function LineNameField(props: {
  lineNumber: string;
  value: string;
  error: string | undefined;
  articles: ArticleOption[] | undefined;
  placeholder?: string;
  cell?: boolean;
  style?: CSSProperties;
  onInput: (description: string) => void;
  onPick: (article: ArticleOption) => void;
  onCreate?: (description: string) => void;
}) {
  const { lineNumber, articles } = props;
  const label = `Bezeichnung Position ${lineNumber}`;
  const placeholder = props.placeholder ?? `Position ${lineNumber}`;
  return (
    <Field className={props.cell ? "line-cell" : undefined} label="Bezeichnung" error={props.error} style={props.style}>
      {(control) =>
        articles ? (
          <ArticleCombobox
            id={control.id}
            label={label}
            placeholder={placeholder}
            value={props.value}
            articles={articles}
            invalid={control["aria-invalid"] === true}
            describedBy={control["aria-describedby"]}
            onInput={props.onInput}
            onPick={props.onPick}
            onCreate={props.onCreate}
          />
        ) : (
          <input
            {...control}
            aria-label={label}
            placeholder={placeholder}
            value={props.value}
            autoComplete="off"
            onChange={(e) => props.onInput(e.target.value)}
          />
        )
      }
    </Field>
  );
}

/**
 * Menge mit Einheit in einem Rahmen (`ComboField`). Der Name „Menge“ gehört zum Feld Menge, die Einheit daneben benennt
 * ihr eigenes Label; `Select` wie jede feste Liste (DESIGN.md)
 */
export function QuantityUnitField(props: {
  lineNumber: string;
  quantity: string;
  unit: string;
  units: readonly string[];
  error: string | undefined;
  cell?: boolean;
  onQuantity: (quantity: string) => void;
  onUnit: (unit: string) => void;
}) {
  const { lineNumber } = props;
  return (
    <Field className={props.cell ? "line-cell" : undefined} label="Menge" error={props.error}>
      {(control) => (
        <ComboField name={`Menge und Einheit Position ${lineNumber}`}>
          <input
            {...control}
            className="num"
            inputMode="decimal"
            aria-label={`Menge Position ${lineNumber}`}
            value={props.quantity}
            onChange={(e) => props.onQuantity(e.target.value)}
          />
          <Select
            label={`Einheit Position ${lineNumber}`}
            value={props.unit}
            options={unitOptions(props.units, props.unit).map((unit) => ({ value: unit, label: unit }))}
            onChange={props.onUnit}
          />
        </ComboField>
      )}
    </Field>
  );
}

/**
 * „Position hinzufügen“ unter der Liste. Ein normaler Knopf, nicht gestrichelt: Neben den leisen Knöpfen für Überschrift
 * und Zwischensumme wirkte die gestrichelte Kante gesperrt (DESIGN.md, Beleg-Editoren)
 */
export function AddLineButton({ id, onClick }: { id?: string; onClick: () => void }) {
  return (
    <button id={id} type="button" className="btn" onClick={onClick}>
      <Icon name="plus" size={16} /> Position hinzufügen
    </button>
  );
}
