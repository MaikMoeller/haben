import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecurringPreview } from "./RecurringFormParts.tsx";
import { type LineState, newLine, parseLine } from "./RecurringLines.tsx";

describe("Karte „Nächste Rechnung“ an der Vorlage", () => {
  const karte = (line: Partial<LineState>) =>
    renderToStaticMarkup(
      createElement(RecurringPreview, {
        nextDate: "2026-12-31",
        period: null,
        amountLabel: "Netto",
        parsed: [parseLine({ ...newLine(undefined), description: "Wartung", ...line }, false)],
        taxTreatment: "regulaer",
        taxNote: "",
      }),
    );

  it("zeigt Überschrift und Textzeile mit eingesetzten Platzhaltern, in der Folge des Blatts (#1210)", () => {
    const html = karte({ heading: "Objekt {monat}", detail: "Prüfung {jahr}", textAfter: "*Turnus* {monat} {jahr}" });
    const stellen = ["Objekt Dezember", "Wartung", "Prüfung 2026", "<strong>Turnus</strong> Dezember 2026"].map((text) => html.indexOf(text));
    expect(stellen).not.toContain(-1);
    expect(stellen).toEqual([...stellen].sort((a, b) => a - b));
  });

  it("rechnet die Summe aus den Positionen, ohne ungültige", () => {
    expect(karte({ quantity: "2", unitPrice: "50,00" })).toContain("netto 100,00");
    expect(karte({ quantity: "2", unitPrice: "" })).toContain("netto 0,00");
  });

  it("zeigt ohne sie nur die Position", () => {
    expect(karte({})).toContain("<li>Wartung</li>");
  });
});
