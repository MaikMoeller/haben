import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TotalsTable } from "./TotalsTable.tsx";

const html = (props: Partial<Parameters<typeof TotalsTable>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(TotalsTable, { rows: [{ label: "Netto", amount: "100,00 €" }], total: { label: "Gesamt", amount: "119,00 €" }, ...props }),
  );

describe("TotalsTable", () => {
  it("zeigt erst die Zeilen, dann das Gesamt", () => {
    expect(html()).toBe(
      '<table class="summen-tabelle"><tbody><tr><th scope="row">Netto</th><td class="num">100,00 €</td></tr>' +
        '<tr class="summen-gesamt"><th scope="row">Gesamt</th><td class="num">119,00 €</td></tr></tbody></table>',
    );
  });

  it("setzt eigene Zeilen davor und den Hinweis unter das Gesamt", () => {
    const before = createElement("tr", null, createElement("td", null, "Rabatt"));
    const text = html({ before, note: "Reverse Charge", caption: "Summe je Beleg", className: "editor-summe" });
    expect(text).toContain('<table class="summen-tabelle editor-summe"><caption class="visually-hidden">Summe je Beleg</caption>');
    const folge = ["Rabatt", "Netto", "Gesamt", "Reverse Charge"].map((teil) => text.indexOf(`>${teil}<`));
    expect(folge).not.toContain(-1);
    expect(folge).toEqual([...folge].sort((a, b) => a - b));
  });
});
