import { formatQuantity, LINE_DESCRIPTION_MAX, parseQuantity } from "@haben/core";
import type { ReactNode } from "react";
import { AddButton } from "../../../components/AddButton.tsx";
import type { ArticleOption } from "../../../components/ArticleCombobox.tsx";
import { EINZEILIG_AB, usePositionenBreite } from "../../../components/InvoiceEditorLines.tsx";
import { LineDetailField } from "../../../components/LineDescription.tsx";
import { AddLineButton, ItemNumberField, LineNameField, QuantityUnitField } from "../../../components/LineFields.tsx";
import { LineActions, LineHeader } from "../../../components/LineHeader.tsx";
import { AddTextLine, duplizierenAktionen, lineLayoutActions } from "../../../components/LineLayout.tsx";
import { LineRows } from "../../../components/LineRows.tsx";
import { bezeichnungFehler, mengeFehler, newLineKey } from "../../../lib/editor-lines.ts";
import { duplizierePosition } from "../../../lib/positionszeilen.ts";

/*
 * Positionen des freien Lieferscheins (#390) mit den Bausteinen des Rechnungseditors (#3119, DESIGN.md, Positionen im
 * Editor): Linie mit Griff und Nummer, ⋯ und Mülleimer, Art.-Nr., Bezeichnung frei oder aus den Artikeln, Beschreibung,
 * Menge mit Einheit, ohne Preise. Ein Artikel füllt Bezeichnung, Beschreibung, Einheit und Artikelnummer. Überschriften
 * gliedern wie auf der Rechnung; eine Zwischensumme gibt es ohne Preise nicht, die aus einer Rechnung bleibt unsichtbar an
 * ihrer Position und wandert mit ihr.
 */

export interface FreeLine {
  key: number;
  description: string;
  detail: string;
  itemNumber: string;
  quantity: string;
  unit: string;
  /** Überschrift über der Position; null ohne */
  heading: string | null;
  /** Textzeile nach der Position (#1210); null ohne */
  textAfter: string | null;
  /**
   * Zwischensumme aus der Rechnung: Sie endet die Gruppe auch im Editor, damit beim Verschieben keine Position über sie
   * hinweg mitwandert, steht aber ohne Preise nicht da (styles.css, `.positionen-lieferschein`) und wird unverändert gespeichert
   */
  subtotalAfter: boolean;
}

export const freeLine = (line?: {
  description?: string;
  detail?: string;
  itemNumber?: string;
  quantity: number;
  unit?: string;
  heading?: string;
  textAfter?: string;
  subtotalAfter?: boolean;
}): FreeLine => ({
  key: newLineKey(),
  description: line?.description ?? "",
  detail: line?.detail ?? "",
  itemNumber: line?.itemNumber ?? "",
  quantity: formatQuantity(line?.quantity ?? 1_000),
  unit: line?.unit || "Stk.",
  heading: line?.heading ? line.heading : null,
  textAfter: line?.textAfter ? line.textAfter : null,
  subtotalAfter: line?.subtotalAfter ?? false,
});

/** Höchstens so viele Positionen nimmt der Server an (freeDeliveryNoteDraftSchema) */
const MAX_LINES = 500;

/**
 * Fehler je Position mit den Prüfungen des Rechnungseditors: Bezeichnung und eine Menge über 0; eine Position ohne Menge
 * stünde nicht auf dem Lieferschein
 */
export function freeLineErrors(lines: FreeLine[]) {
  return Object.fromEntries(
    lines.flatMap((line, i) => [
      [`b${i}`, bezeichnungFehler(line.description)],
      [`m${i}`, mengeFehler(line.quantity)],
    ]),
  ) as Record<`b${number}` | `m${number}`, string | null>;
}

/** Was der Entwurf speichert; eine leere Überschrift oder Textzeile fällt weg wie in der Rechnung */
export const freeLinesInput = (lines: FreeLine[]) =>
  lines.map((line) => ({
    description: line.description.trim(),
    detail: line.detail.trim(),
    itemNumber: line.itemNumber.trim(),
    quantity: parseQuantity(line.quantity) ?? 0,
    unit: line.unit,
    ...(line.heading?.trim() ? { heading: line.heading.trim() } : {}),
    ...(line.textAfter?.trim() ? { textAfter: line.textAfter.trim() } : {}),
    ...(line.subtotalAfter ? { subtotalAfter: true } : {}),
  }));

type Props = {
  lines: FreeLine[];
  setLines: (update: (prev: FreeLine[]) => FreeLine[]) => void;
  units: readonly string[];
  articles: ArticleOption[];
  error: (key: `b${number}` | `m${number}`) => string | undefined;
};

export function FreeLines(props: Props) {
  const { lines, setLines } = props;
  const frame = usePositionenBreite(EINZEILIG_AB);
  const update = (key: number, patch: Partial<FreeLine>) => setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const full = lines.length >= MAX_LINES;
  return (
    <div className="positionen-beleg-rahmen positionen-lieferschein" ref={frame.ref} data-breite={frame.step}>
      <LineRows
        lines={lines}
        setLines={setLines}
        nummern={lines.map((_, i) => String(i + 1))}
        grouped={false}
        subtotals={[]}
        updateHeading={(key, heading) => update(key, { heading })}
        updateTextAfter={(key, textAfter) => update(key, { textAfter })}
        removeLayout={(key, was) => update(key, was === "ueberschrift" ? { heading: null } : { subtotalAfter: false })}
        renderLine={(line, index, handle) => (
          <FreeLineRow
            key={line.key}
            {...props}
            line={line}
            index={index}
            handle={handle}
            update={(patch) => update(line.key, patch)}
            duplicate={() => setLines((prev) => duplizierePosition(prev, line.key, newLineKey(), MAX_LINES))}
            anzahl={lines.length}
            remove={lines.length > 1 ? () => setLines((prev) => prev.filter((l) => l.key !== line.key)) : null}
          />
        )}
      />
      {/* Linie darüber schließt die letzte Position ab: Die Knöpfe gehören zur Liste, nicht zu ihr (#355) */}
      {full ? (
        <p className="small muted" style={{ margin: 0 }}>
          Höchstens {MAX_LINES} Positionen.
        </p>
      ) : (
        <div className="actions positionen-aktionen">
          <AddLineButton onClick={() => setLines((prev) => [...prev, freeLine()])} />
          <AddButton
            name="Position mit Überschrift hinzufügen"
            onClick={() => setLines((prev) => [...prev, { ...freeLine(), heading: "" }])}
            fokus={() => [...document.querySelectorAll<HTMLElement>("input.line-heading")].at(-1)}
          >
            Überschrift
          </AddButton>
          <AddTextLine last={lines.at(-1)} update={update} />
        </div>
      )}
    </div>
  );
}

function FreeLineRow(
  props: Props & {
    line: FreeLine;
    index: number;
    handle: ReactNode;
    update: (patch: Partial<FreeLine>) => void;
    duplicate: () => void;
    anzahl: number;
    remove: (() => void) | null;
  },
) {
  const { line, index, update, units, articles, error } = props;
  const number = String(index + 1);
  // Nur „Duplizieren“, „Überschrift darüber einfügen“ und „Textzeile darunter einfügen“: Zwischensumme und Preis gibt es auf dem Lieferschein nicht
  const menu = [
    ...duplizierenAktionen(props.anzahl, props.duplicate, MAX_LINES),
    ...lineLayoutActions({ ...line, hidePrice: false }, update).filter((item) => item.key === "ueberschrift" || item.key === "textzeile"),
  ];
  return (
    <div className="line-row with-discount" data-line-key={line.key}>
      <LineHeader griff={props.handle} nummer={number} pos aktionen={<LineActions art="Position" nummer={number} menue={menu} entfernen={props.remove} />} />
      <div className="line-main">
        <div className="line-title">
          <ItemNumberField cell lineNumber={number} value={line.itemNumber} onChange={(itemNumber) => update({ itemNumber })} />
          <LineNameField
            cell
            lineNumber={number}
            value={line.description}
            error={error(`b${index}`)}
            articles={articles}
            onInput={(description) => update({ description: description.slice(0, LINE_DESCRIPTION_MAX) })}
            onPick={(a) => update({ description: a.description, detail: a.detail, itemNumber: a.number, unit: a.unit || "Stk." })}
          />
          <div className="line-unter-name">
            <LineDetailField lineNumber={number} value={line.detail} onChange={(detail) => update({ detail })} />
          </div>
        </div>
      </div>
      <div className="line-zahlen line-zahlen-menge">
        <QuantityUnitField
          cell
          lineNumber={number}
          quantity={line.quantity}
          unit={line.unit}
          units={units}
          error={error(`m${index}`)}
          onQuantity={(quantity) => update({ quantity })}
          onUnit={(unit) => update({ unit })}
        />
      </div>
    </div>
  );
}
