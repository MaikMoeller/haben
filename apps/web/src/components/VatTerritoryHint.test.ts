import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { VatTerritory } from "@haben/core";
import { VatTerritoryHint } from "./VatTerritoryHint.tsx";

const render = (country: string | undefined, postalCode: string | undefined, confirmed?: VatTerritory) =>
  renderToStaticMarkup(createElement(VatTerritoryHint, { id: "gebiet", country, postalCode, confirmed }));

describe("VatTerritoryHint", () => {
  it("steht ohne Sondergebiet leer da, damit der Screenreader den Hinweis ansagt, sobald er erscheint (#3156)", () => {
    expect(render("ES", "28001")).toMatch(/^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*><\/div>$/);
    expect(render(undefined, undefined)).toMatch(/^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*><\/div>$/);
  });

  it("nennt das Sondergebiet in derselben Live-Region", () => {
    expect(render("ES", "38001")).toMatch(
      /^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*>Kanarische Inseln: umsatzsteuerlich Drittland\. Anschrift und gewählte Umsatzsteuer-Behandlung prüfen\. Anhand der PLZ erkannt\.<\/div>$/,
    );
  });

  it("nennt die ausdrückliche Bestätigung eines Sondergebiets ohne passende PLZ", () => {
    expect(render("DE", "27499", "helgoland")).toMatch(
      /^<div id="gebiet" class="field-hint" aria-live="polite"[^>]*>Helgoland: umsatzsteuerlich Drittland.*Ausdrücklich angegeben und bestätigt\.<\/div>$/,
    );
  });
});
