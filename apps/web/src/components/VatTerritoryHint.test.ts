import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VatTerritoryHint } from "./VatTerritoryHint.tsx";

const render = (country: string | undefined, postalCode: string | undefined) =>
  renderToStaticMarkup(createElement(VatTerritoryHint, { id: "gebiet", country, postalCode }));

describe("VatTerritoryHint", () => {
  it("steht ohne Sondergebiet leer da, damit der Screenreader den Hinweis ansagt, sobald er erscheint (#3156)", () => {
    expect(render("ES", "28001")).toMatch(/^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*><\/div>$/);
    expect(render(undefined, undefined)).toMatch(/^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*><\/div>$/);
  });

  it("nennt das Sondergebiet in derselben Live-Region", () => {
    expect(render("ES", "38001")).toMatch(
      /^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*>Kanarische Inseln: umsatzsteuerlich Drittland\. Anschrift und gewählte Umsatzsteuer-Behandlung prüfen\.<\/div>$/,
    );
  });
});
