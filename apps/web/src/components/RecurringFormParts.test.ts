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
        reference: { from: "2026-12-01", to: "2026-12-31" },
        amountLabel: "Netto",
        sum: 10_000,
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

  it("zeigt ohne sie nur die Position", () => {
    expect(karte({})).toContain("<li>Wartung</li>");
  });
});
