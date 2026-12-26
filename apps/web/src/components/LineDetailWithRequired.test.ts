import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { pflichtfeldFehler } from "../lib/pflichtfelder-editor.ts";
import type { ArticleOption } from "./ArticleCombobox.tsx";
import { parseRequiredFields, requiredFieldRows } from "./ArticleRequiredFields.tsx";
import { LineDetailWithRequired } from "./LineDetailWithRequired.tsx";
import { lineState } from "./RecurringLines.tsx";

/*
 * Pflichtfelder der Artikel (#1142) in der Oberfläche: Feld und Beschreibung lesen beide aus `detail`. Tippen, Speichern und
 * Festschreiben im Browser prüft e2e/rechnungen-artikel.spec.ts.
 */

const NOTEBOOK: ArticleOption = {
  id: "a-1",
  number: "NB-14",
  description: "Notebook 14 Zoll",
  detail: "",
  descriptionEn: "",
  detailEn: "",
  unit: "Stk.",
  unitPrice: 149900,
  priceIncludesTax: false,
  taxRate: 1900,
  arbeitskosten: false,
  arbeitsanteil: null,
  discounts: [],
  requiredFields: ["Seriennummer", "Garantie bis"],
};

function felder(detail: string, itemNumber = "NB-14") {
  const line = lineState({ itemNumber, description: "Notebook 14 Zoll", detail, quantity: 1000, unit: "Stk.", unitPrice: 149900, taxRate: 1900 });
  const fehler = pflichtfeldFehler([line], [NOTEBOOK]);
  return renderToStaticMarkup(
    createElement(LineDetailWithRequired, { line, nummer: "2", articles: [NOTEBOOK], error: (key) => fehler[key] ?? undefined, onChange: () => undefined }),
  );
}

/** Das Eingabefeld mit diesem aria-label */
const eingabe = (html: string, label: string) => html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? "";

describe("Pflichtfelder an der Position", () => {
  it("zeigt je Pflichtfeld den Wert aus der Beschreibung und darunter nur den übrigen Text", () => {
    const html = felder("512 GB SSD\nSeriennummer: SN-0001\nGarantie bis: 24.12.2028");
    expect(eingabe(html, "Seriennummer zu Position 2")).toContain('value="SN-0001"');
    expect(eingabe(html, "Garantie bis zu Position 2")).toContain('value="24.12.2028"');
    expect(html).toMatch(/<textarea[^>]*>512 GB SSD<\/textarea>/);
    expect(html).not.toContain("fehlt");
  });

  it("meldet nur das leere Feld, mit aria-invalid und Verweis auf die Meldung", () => {
    const html = felder("Seriennummer: SN-0001");
    expect(eingabe(html, "Seriennummer zu Position 2")).not.toContain("aria-invalid");
    const leer = eingabe(html, "Garantie bis zu Position 2");
    expect(leer).toContain('aria-invalid="true"');
    const meldung = leer.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`id="${meldung}"[^>]*>Garantie bis fehlt\\.`));
  });

  it("fragt eine Position mit anderer Artikelnummer nichts", () => {
    expect(felder("Seriennummer: SN-0001", "X-1")).not.toContain("line-pflichtfelder");
  });
});

describe("Pflichtfelder am Artikel", () => {
  it("nimmt die Namen ohne Leerzeichen am Rand und meldet einen doppelten an seiner Zeile", () => {
    const rows = requiredFieldRows([" Seriennummer ", "Garantie bis", "seriennummer"]);
    const { requiredFields, errors } = parseRequiredFields(rows);
    expect(requiredFields).toEqual(["Seriennummer", "Garantie bis", "seriennummer"]);
    expect(errors).toEqual({ "pflicht-alt-0": null, "pflicht-alt-1": null, "pflicht-alt-2": "Wähle einen anderen Namen, diesen gibt es schon." });
  });
});
