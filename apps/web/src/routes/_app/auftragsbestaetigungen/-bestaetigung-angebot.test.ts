import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formKey, QuotePositions, selectionState, useQuoteSelection } from "./-bestaetigung-angebot.tsx";

type Quote = Parameters<typeof formKey>[0];
type Line = Quote["lines"][number];

const line = (quotePosition: number, patch: Record<string, unknown> = {}) =>
  ({
    position: quotePosition,
    quotePosition,
    number: String(quotePosition),
    description: `Leistung ${quotePosition}`,
    unit: "Std.",
    quantity: 20_000,
    confirmed: 0,
    unitPrice: 12_000,
    taxRate: 1900,
    fixedDiscount: false,
    otherVariant: false,
    ...patch,
  }) as unknown as Line;

const quote = (lines: Line[], patch: Record<string, unknown> = {}) =>
  ({
    id: "angebot",
    currency: "EUR",
    lines,
    priceMode: "netto",
    discount: null,
    buyerOrderReference: "",
    planOnlyComplete: false,
    selection: [],
    existing: [],
    ...patch,
  }) as unknown as Quote;

const Probe = ({ value }: { value: Quote }) => createElement(QuotePositions, { quote: value, selection: useQuoteSelection(value), error: () => undefined });
const html = (value: Quote) => renderToStaticMarkup(createElement(Probe, { value })).replaceAll("\u00a0", " ");

describe("Auswahl der Auftragsbestätigung aus einem Angebot (#3182)", () => {
  const festerGesamtrabatt = quote([line(1), line(2)], { discount: { kind: "betrag", value: 50_000 } });

  it("zeigt keine Summe, solange die Auswahl so nicht geht", () => {
    expect(selectionState(festerGesamtrabatt, ["1", "0"]).gross).toBeNull();
    expect(selectionState(quote([line(1), line(2)]), ["zwei", "1"]).gross).toBeNull();
    expect(selectionState(quote([line(1)]), ["0"]).gross).toBe(0);
    expect(selectionState(quote([line(1)]), ["5"]).gross).toBe(71_400);
  });

  it("meldet den festen Gesamtrabatt an der geänderten Position", () => {
    expect(selectionState(festerGesamtrabatt, ["20", "5"]).errors).toEqual({
      q0: null,
      q1: "Fester Gesamtrabatt: nur mit allen Positionen und Mengen.",
    });
  });

  it("unterscheidet eine unlesbare von einer zu großen Menge", () => {
    const { errors } = selectionState(quote([line(1), line(2)]), ["zwei", "99999999999"]);
    expect(errors.q0).toBe("Menge wie 5 oder 0,5 eingeben.");
    expect(errors.q1).toMatch(/^Menge darf höchstens /);
  });

  it("nennt die Positionen wie das Angebot", () => {
    expect(html(quote([line(1), line(3, { number: "2" })]))).toContain('aria-label="Diese Bestätigung Position 2 in Std."');
  });

  it("nennt Positionsrabatt und prozentualen Gesamtrabatt, sodass die Summe nachvollziehbar ist", () => {
    const markup = html(
      quote([line(1, { discount: { kind: "betrag", value: 3_000 } }), line(2, { discount: { kind: "prozent", value: 500 } })], {
        discount: { kind: "prozent", value: 1_000 },
      }),
    );
    expect(markup).toContain("fester Rabatt 30,00 €");
    expect(markup).toContain("5 % Rabatt");
    expect(markup).toContain("nach 10 % Gesamtrabatt");
  });

  it("warnt nicht vor dem eigenen Vorschlag, wenn alles schon bestätigt ist", () => {
    const markup = html(quote([line(1, { confirmed: 20_000 })]));
    expect(markup).toContain("Alles ist schon bestätigt.");
    expect(markup).not.toContain("offen sind 0");
  });

  it("sagt den Hinweis zur anderen Variante in einer Live-Region an (WCAG 4.1.3)", () => {
    expect(html(quote([line(1)])).match(/role="status"/g)).toHaveLength(1);
    expect(html(quote([line(1, { otherVariant: true })]))).toMatch(/role="status"><div class="banner banner-info">.*andere Variante/);
  });

  it("beginnt das Formular neu, sobald eine Bestätigung oder die Auswahl dazugekommen ist", () => {
    const vorher = formKey(quote([line(1)]));
    expect(formKey(quote([line(1)], { existing: [{ id: "ab-1" }] }))).not.toBe(vorher);
    expect(formKey(quote([line(2)], { selection: [2] }))).not.toBe(vorher);
  });
});
