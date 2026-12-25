import {
  computeInvoiceTotals,
  deliveryRemainder,
  formatCurrency,
  formatQuantity,
  formatQuantityWithUnit,
  formatRate,
  LINE_QUANTITY_MAX,
  overDeliveries,
  parseQuantity,
} from "@haben/core";
import { useState } from "react";
import { Field } from "../../../components/Field.tsx";
import { FixedValue } from "../../../components/FixedValue.tsx";
import { Icon } from "../../../components/Icon.tsx";
import { EINZEILIG_AB, usePositionenBreite } from "../../../components/InvoiceEditorLines.tsx";
import { LineHeader } from "../../../components/LineHeader.tsx";
import type { NewConfirmation } from "./-bestaetigung-zustand.ts";

/* Positionen und Teilmengen der Auftragsbestätigung aus einem Angebot (#3182) */

type Quote = NonNullable<NewConfirmation["quote"]>;

/** Vorschlag je Position: was noch nicht bestätigt ist. Ist alles bestätigt, eine neue Fassung mit den Mengen des Angebots */
function proposed(quote: Quote): string[] {
  const rest = quote.lines.map((line) => deliveryRemainder(line.quantity, line.confirmed));
  const nothingLeft = rest.every((quantity) => quantity === 0);
  return quote.lines.map((line, i) => formatQuantity(nothingLeft ? line.quantity : rest[i]!));
}

/** Menge aus dem Feld; leer = 0 (nicht bestätigen), null = unlesbar */
const quantityOf = (input: string) => (input.trim() === "" ? 0 : parseQuantity(input));

const usable = (quantity: number | null): quantity is number => quantity !== null && quantity <= LINE_QUANTITY_MAX;

function lineError(line: Quote["lines"][number], quantity: number | null): string | null {
  if (quantity === null) return "Menge wie 5 oder 0,5 eingeben.";
  if (quantity > LINE_QUANTITY_MAX) return `Menge darf höchstens ${formatQuantity(LINE_QUANTITY_MAX)} sein.`;
  if (line.fixedDiscount && quantity !== 0 && quantity !== line.quantity) return "Fester Rabatt: nur mit der ganzen Menge oder mit 0.";
  return null;
}

/** Was aus den Eingaben folgt; `gross` ist null, solange die Auswahl so nicht geht */
export function selectionState(quote: Quote, quantities: string[]) {
  const { lines } = quote;
  const parsed = quantities.map(quantityOf);
  const chosen = lines.flatMap((line, i) => (usable(parsed[i]!) && parsed[i] ? [{ ...line, quantity: parsed[i]! }] : []));
  const changed = lines.findIndex((line, i) => parsed[i] !== line.quantity);
  const nothing = parsed.every((quantity) => quantity === 0);
  // Was die ganze Auswahl betrifft, steht am ersten Feld, beim Gesamtrabatt an der ersten geänderten Position
  const fixedTotal = changed >= 0 && quote.discount?.kind === "betrag";
  const whole = (i: number) => {
    if (nothing) return i === 0 ? "Mindestens eine Position mit Menge über 0 eintragen." : null;
    return fixedTotal && i === changed ? "Fester Gesamtrabatt: nur mit allen Positionen und Mengen." : null;
  };
  const errors = Object.fromEntries(lines.map((line, i) => [`q${i}`, lineError(line, parsed[i]!) ?? whole(i)]));
  const valid = nothing || Object.values(errors).every((error) => error === null);
  return {
    parsed,
    chosen,
    errors,
    partial: changed >= 0,
    gross: valid ? computeInvoiceTotals(chosen, quote.priceMode, quote.discount).gross : null,
  };
}

/** Schlüssel des Formulars: Der Router zeigt erst den alten Stand, mit neuem Stand beginnt der Vorschlag neu */
export const formKey = (quote: Quote) => [quote.id, quote.selection.join(","), ...quote.existing.map((confirmation) => confirmation.id)].join(" ");

/** Eingaben und was aus ihnen folgt; ohne Angebot leer */
export function useQuoteSelection(quote: NewConfirmation["quote"]) {
  const [quantities, setQuantities] = useState(() => (quote ? proposed(quote) : []));
  const [orderNumber, setOrderNumber] = useState(quote?.buyerOrderReference ?? "");
  const state = quote ? selectionState(quote, quantities) : { parsed: [], chosen: [], errors: {}, partial: false, gross: 0 };
  return {
    quantities,
    setQuantities,
    orderNumber,
    setOrderNumber,
    ...state,
    input: () => ({ lines: state.chosen.map((line) => ({ position: line.quotePosition, quantity: line.quantity })), buyerOrderReference: orderNumber }),
  };
}

export type QuoteSelection = ReturnType<typeof useQuoteSelection>;

/** Je angenommener Position die Menge des Angebots, die schon bestätigte und die dieser Bestätigung */
export function QuotePositions({ quote, selection, error }: { quote: Quote; selection: QuoteSelection; error: (key: string) => string | undefined }) {
  const frame = usePositionenBreite(EINZEILIG_AB);
  const { quantities, setQuantities } = selection;
  return (
    <section className="card" aria-labelledby="auswahl">
      <h2 id="auswahl">Angenommene Positionen</h2>
      <p className="hint">Mit Menge 0 kommt eine Position nicht auf die Bestätigung. Der Einzelpreis bleibt.</p>
      {quote.discount?.kind === "betrag" && (
        <p className="hint">Das Angebot hat einen festen Gesamtrabatt: Es lässt sich nur mit allen Positionen und Mengen bestätigen.</p>
      )}
      <div className="positionen-beleg-rahmen positionen-bestaetigt" ref={frame.ref} data-breite={frame.step} role="list" aria-label="Mengen je Position">
        {quote.lines.map((line, i) => (
          <div key={line.quotePosition} className="line-row" role="listitem">
            <LineHeader griff={null} nummer={line.number} pos />
            <div className="line-main line-cell">
              <span className="line-cell-label">Bezeichnung</span>
              <span className="line-fest-name">{line.description}</span>
              <span className="small muted">
                {formatCurrency(line.unitPrice, quote.currency)} je {line.unit}
                {line.discount &&
                  (line.discount.kind === "betrag"
                    ? ` · fester Rabatt ${formatCurrency(line.discount.value, quote.currency)}`
                    : ` · ${formatRate(line.discount.value)} Rabatt`)}
              </span>
            </div>
            <div className="line-zahlen-lieferung">
              <FixedValue label="Angeboten" quantity={line.quantity} unit={line.unit} />
              <FixedValue label="Bestätigt" quantity={line.confirmed} unit={line.unit} />
              <Field className="line-cell" label="Diese Bestätigung" error={error(`q${i}`)}>
                {(control) => (
                  <span className="feld-mit-einheit">
                    <input
                      {...control}
                      className="num"
                      inputMode="decimal"
                      aria-label={`Diese Bestätigung Position ${line.number} in ${line.unit}`}
                      autoComplete="off"
                      value={quantities[i]}
                      onChange={(e) => setQuantities(quantities.map((q, j) => (j === i ? e.target.value : q)))}
                    />
                    <span aria-hidden="true">{line.unit}</span>
                  </span>
                )}
              </Field>
            </div>
          </div>
        ))}
      </div>
      {/* Die Live-Region steht immer da, damit Screenreader die Hinweise ansagen (WCAG 4.1.3) */}
      <div className="stack" role="status">
        <MoreThanQuoted quote={quote} selection={selection} />
        <OtherVariant quote={quote} selection={selection} />
      </div>
      <p className="amount">
        <strong>{selection.gross === null ? "–" : formatCurrency(selection.gross, quote.currency)} brutto</strong>
        {quote.discount?.kind === "prozent" && ` nach ${formatRate(quote.discount.value)} Gesamtrabatt`}
      </p>
    </section>
  );
}

/** Haupt- und Alternativposition zählen beim Abrechnen zusammen, das zeigt „Bestätigt“ je Position nicht */
function OtherVariant({ quote, selection }: { quote: Quote; selection: QuoteSelection }) {
  const lines = quote.lines.filter((line, i) => line.otherVariant && (selection.parsed[i] ?? 0) > 0);
  if (lines.length === 0) return null;
  return (
    <div className="banner banner-info">
      <Icon name="info" />
      <div>
        Zu {lines.map((line) => `Position ${line.number}`).join(", ")} ist schon eine andere Variante bestätigt. {NOT_ALL_BILLABLE}
      </div>
    </div>
  );
}

const NOT_ALL_BILLABLE = "Gehen Bestätigungen zusammen über das Angebot hinaus, gelten sie als Fassungen derselben Bestellung und sind nicht alle abrechenbar.";

/** Hinweis, keine Sperre (#1572) */
function MoreThanQuoted({ quote, selection }: { quote: Quote; selection: QuoteSelection }) {
  const over = overDeliveries(
    quote.lines.map((line, i) => ({ position: line.quotePosition, ordered: line.quantity, delivered: line.confirmed, quantity: selection.parsed[i] ?? 0 })),
  );
  const allConfirmed = quote.lines.every((line) => line.confirmed >= line.quantity);
  return (
    <>
      {over.length > 0 && (
        <div className="banner banner-info">
          <Icon name="info" />
          {allConfirmed ? (
            <div>Alles ist schon bestätigt. Vorgeschlagen sind die Mengen des Angebots für eine neue Fassung; rechne nur eine der Bestätigungen ab.</div>
          ) : (
            <div>
              Mehr als im Angebot offen, Festschreiben geht trotzdem. {NOT_ALL_BILLABLE}
              <ul className="banner-list">
                {over.map(({ position, quantity, remainder }) => {
                  const line = quote.lines.find((candidate) => candidate.quotePosition === position)!;
                  return (
                    <li key={position}>
                      Position {line.number}: {formatQuantityWithUnit(quantity, line.unit)} eingetragen, offen sind{" "}
                      {formatQuantityWithUnit(remainder, line.unit)}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
      {selection.partial && quote.planOnlyComplete && <p className="hint">Der Zahlungsplan hat feste Beträge: Auf eine Teilmenge druckt Haben ihn nicht.</p>}
    </>
  );
}
