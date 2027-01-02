import { type Arbeitsanteil, type Discount, parseEuro, parseQuantity } from "@haben/core";
import type { ReactNode } from "react";
import { emptyLine, type LineState, nullPosition, parseArbeitskosten, type PositionsFeld, type PositionsZuordnung, toLineState } from "../lib/editor-lines.ts";
import type { RabattHinweis } from "../lib/serien-artikel.ts";
import { ArbeitskostenZelle } from "./ArbeitskostenField.tsx";
import type { ArticleOption } from "./ArticleCombobox.tsx";
import { LineZahlen } from "./InvoiceEditorLineRow.tsx";
import { LineDetailField } from "./LineDescription.tsx";
import { ItemNumberField, LineNameField } from "./LineFields.tsx";
import { LineDetailWithRequired } from "./LineDetailWithRequired.tsx";
import { DiscountHint, discountHintId, ZeroHint } from "./LineErrors.tsx";
import { LineActions, LineHeader } from "./LineHeader.tsx";
import { lineLayoutActions } from "./LineLayout.tsx";
import type { ActionMenuItem } from "./MoreActionsMenu.tsx";
import { KindTag } from "./QuoteLines.tsx";

export type { LineState } from "../lib/editor-lines.ts";

// Serie und direkte Auftragsbestätigung teilen die Position. Einen Positionsrabatt gibt es nur im Auftrag.
export type Rate = 1900 | 700 | 0;

export type RecurringLine = PositionsZuordnung & {
  description: string;
  detail: string;
  itemNumber?: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  taxRate: Rate;
  /** § 35a EStG (#712); fehlt bei Vorlagen von vor dem Feld */
  arbeitskosten?: boolean;
  /** Teil davon (#3620); fehlt bei Vorlagen von vor dem Feld */
  arbeitsanteil?: Arbeitsanteil | null;
  /** Überschrift, Textzeile (#1210), Zwischensumme und ausgeblendeter Preis auf dem Blatt (#2084); fehlen bei Vorlagen von vor den Feldern */
  heading?: string;
  textAfter?: string;
  subtotalAfter?: boolean;
  hidePrice?: boolean;
};

export const lineState = (line: RecurringLine): LineState => toLineState(line);

/** Neue Position mit Einheit und Steuersatz der letzten */
export const newLine = (last: LineState | undefined): LineState => emptyLine(last?.unit ?? "Psch.", last?.taxRate ?? 1900);

export type ParsedLine = RecurringLine & {
  itemNumber: string;
  arbeitskosten: boolean;
  arbeitsanteil: Arbeitsanteil | null;
  heading: string;
  textAfter: string;
  subtotalAfter: boolean;
  hidePrice: boolean;
  discount?: Discount | null;
  valid: boolean;
};

/** Position mit gelesenen Zahlen; special: die Behandlung lässt nur 0 % zu (`fixedRate`), dann immer 0 % */
export function parseLine(line: LineState, special: boolean): ParsedLine {
  const quantity = parseQuantity(line.quantity);
  const unitPrice = parseEuro(line.unitPrice);
  const { fehler: anteilFehler, ...kosten } = parseArbeitskosten(line);
  return {
    description: line.description.trim(),
    detail: line.detail.trim(),
    itemNumber: line.itemNumber.trim(),
    quantity: quantity ?? 0,
    unit: line.unit,
    unitPrice: unitPrice ?? 0,
    taxRate: special ? (0 as Rate) : line.taxRate,
    ...kosten,
    heading: line.heading?.trim() ?? "",
    textAfter: line.textAfter?.trim() ?? "",
    subtotalAfter: line.subtotalAfter,
    hidePrice: line.hidePrice,
    ...(line.kost1Id === undefined ? {} : { kost1Id: line.kost1Id }),
    ...(line.kost2Id === undefined ? {} : { kost2Id: line.kost2Id }),
    valid: quantity !== null && quantity > 0 && unitPrice !== null && line.description.trim() !== "" && anteilFehler === null,
  };
}

export type LineCatalog = {
  articles: ArticleOption[];
  onPick: (article: ArticleOption) => void;
  /** Feld für den Positionsrabatt; fehlt es, meldet `rabattHinweis` einen Rabatt je Kunde, der nicht abgezogen wird */
  mitRabatt: boolean;
  rabattHinweis: RabattHinweis | null;
};

type RowProps = {
  zeile: {
    line: LineState;
    parsed: ParsedLine;
    /** Nummer wie auf dem Blatt, gegliedert 2.1 (#2259) */
    nummer: string;
    /** Fehler je Feld der Position aus der Prüfung beim Speichern */
    meldung: (feld: PositionsFeld) => string | undefined;
    /** Griff zum Verschieben vorn in der Linie (#358); null, solange es nur eine Position gibt */
    griff: ReactNode;
  };
  aktionen: {
    update: (patch: Partial<LineState>) => void;
    /** Ohne weitere Position fehlt „Entfernen“, eine Vorlage braucht eine (DESIGN.md, Gesperrte Knöpfe) */
    remove: (() => void) | null;
    duplicateActions?: ActionMenuItem[];
  };
  catalog: LineCatalog;
  special: boolean;
  /** Wie in `LineZahlen` (InvoiceEditorLineRow.tsx) */
  assetDisposal?: boolean | undefined;
  /** Einzelpreise brutto (Name über dem Preis) */
  grossPrices: boolean;
  /** Name über dem Betrag: „Gesamt netto“ oder „Gesamt brutto“ */
  amountLabel: string;
  units: readonly string[];
  /** Auswahl „Material oder Arbeit“ zeigen (§ 35a EStG) */
  arbeitskosten: boolean;
  /** Unter „Preis ausblenden“: was die E-Rechnung dann nennt; nur, wo eine Rechnung entsteht */
  preisHinweis?: string;
  /** Fehler je Pflichtfeld des Artikels (#1142); fehlt, wo keine Rechnung entsteht und die Position sie nicht abfragt */
  pflichtfeldFehler?: ((key: string) => string | undefined) | undefined;
};

/**
 * Eine Position wie im Rechnungseditor: die Linie mit Griff, Nummer, ⋯ und Mülleimer, darunter Art.-Nr., Bezeichnung und
 * Beschreibung, dahinter die Zahlen, jedes Feld mit seinem Namen darüber. Wie sie umbricht, entscheidet die Breite der Karte
 * (`data-breite` an `.positionen-beleg-rahmen`)
 */
export function RecurringLineRow(props: RowProps) {
  const {
    zeile: { line, nummer, meldung, griff, parsed },
    aktionen: { update, remove, duplicateActions = [] },
    catalog,
  } = props;
  const { rabattHinweis } = catalog;
  return (
    <div className="line-row with-discount" data-line-key={line.key}>
      <LineHeader
        griff={griff}
        nummer={nummer}
        pos
        zusatz={<KindTag kind={null} mainNumber={null} hidePrice={line.hidePrice} />}
        aktionen={
          <LineActions
            art="Position"
            nummer={nummer}
            menue={[...duplicateActions, ...lineLayoutActions(line, update, line.hidePrice ? undefined : props.preisHinweis)]}
            entfernen={remove}
          />
        }
      />
      <div className="line-main">
        <div className={props.arbeitskosten ? "line-title with-kind" : "line-title"}>
          <ItemNumberField cell lineNumber={nummer} value={line.itemNumber} onChange={(itemNumber) => update({ itemNumber })} />
          <LineNameField
            cell
            lineNumber={nummer}
            value={line.description}
            error={meldung("bezeichnung")}
            articles={catalog.articles.length > 0 ? catalog.articles : undefined}
            onInput={(description) => update({ description })}
            onPick={catalog.onPick}
          />
          {props.arbeitskosten && <ArbeitskostenZelle nummer={nummer} line={line} error={meldung("arbeitsanteil")} onChange={update} />}
          <div className="line-unter-name">
            {props.pflichtfeldFehler ? (
              <LineDetailWithRequired
                line={line}
                nummer={nummer}
                articles={catalog.articles}
                error={props.pflichtfeldFehler}
                onChange={(detail) => update({ detail })}
              />
            ) : (
              <LineDetailField lineNumber={nummer} value={line.detail} onChange={(detail) => update({ detail })} />
            )}
          </div>
        </div>
      </div>
      <LineZahlen
        line={line}
        parsed={parsed}
        nummer={nummer}
        zelle={meldung}
        units={props.units}
        amountLabel={props.amountLabel}
        currencyCode="EUR"
        grossPrices={props.grossPrices}
        fixedRate={props.special ? 0 : null}
        assetDisposal={props.assetDisposal}
        mitRabatt={catalog.mitRabatt}
        preisHinweisId={rabattHinweis ? discountHintId(line.key) : undefined}
        update={update}
      />
      {nullPosition(parsed) && <ZeroHint lineKey={line.key} />}
      {rabattHinweis && <DiscountHint lineKey={line.key} {...rabattHinweis} />}
    </div>
  );
}
