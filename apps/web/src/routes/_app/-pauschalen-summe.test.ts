import { formatEuro } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SummenKarte } from "./-pauschalen-summe.tsx";

/** Dieselben Zahlen wie im Abnahmelauf: 1.260,00 € Arbeitszimmer, dazu 18,00 € Tagespauschale im Dezember */
const karte = (summe: { gezahlt: number; einkommenswirksam: number }, ausschluss: number) =>
  renderToStaticMarkup(createElement(SummenKarte, { year: 2025, summe, ausschluss }));

describe("Summenkarte der Pauschalen-Seite", () => {
  it("zeigt den EÜR-Wert als Summe und nennt den ausgeschlossenen Anteil nur daneben (#3151)", () => {
    const html = karte({ gezahlt: 127_800, einkommenswirksam: 126_000 }, 1_800);
    expect(html).toContain(`<div class="kpi-value">${formatEuro(126_000)}</div>`);
    expect(html).toContain("weniger Gewinn laut EÜR");
    expect(html).toContain(`${formatEuro(127_800)} gebucht, davon ${formatEuro(1_800)} nicht in der EÜR`);
    // Die gebuchte Summe steht nicht als Wert der Karte: Zwei gleichrangige Zahlen für dieselbe Größe wären der Befund
    expect(html).not.toContain(`<div class="kpi-value">${formatEuro(127_800)}</div>`);
  });

  it("nennt ohne Ausschluss keinen zweiten Betrag", () => {
    const html = karte({ gezahlt: 126_000, einkommenswirksam: 126_000 }, 0);
    expect(html).toContain(`<div class="kpi-value">${formatEuro(126_000)}</div>`);
    expect(html).not.toContain("gebucht");
  });
});
