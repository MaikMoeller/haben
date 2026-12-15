import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InvoiceCorrectionBalance } from "./InvoiceCorrectionBalance.tsx";

type Editor = ComponentProps<typeof InvoiceCorrectionBalance>["editor"];
const stand = (props: Partial<Editor> = {}) => {
  const editor: Editor = {
    corrects: { number: "R-1", issueDate: "2026-06-01", finalInvoiceGross: 83_300 },
    correctionBasis: [{ rate: 1900, base: 50_000, tax: 9_500 }],
    currencyCode: "EUR",
    keptDeductions: [],
    previewNet: -10_000,
    previewGross: -11_900,
    ...props,
  };
  return renderToStaticMarkup(createElement(InvoiceCorrectionBalance, { editor })).replaceAll("\u00a0", " ");
};

describe("Stand im Korrekturentwurf einer Schlussrechnung (#3222)", () => {
  it("zeigt vorherige und aktuelle Minderung getrennt und zählt beide genau einmal", () => {
    const html = stand();
    expect(html).toContain("833,00 €");
    expect(html).toContain("-238,00 €");
    expect(html).toContain("-119,00 €");
    expect(html).toContain("476,00 €");
    expect(html).not.toContain("ältere Entwurf");
  });

  it("erklärt die übernommenen Abzüge eines älteren Entwurfs", () => {
    const keptDeductions = [{ description: "Abschlag", unit: "Psch.", quantity: 1000, unitPrice: 30_000, taxRate: 1900, deductionOf: "A-1" }] as const;
    expect(stand({ keptDeductions: [...keptDeductions] })).toContain("Dieser ältere Entwurf rechnet die Abschläge wieder hinzu");
  });

  it("bleibt bei gewöhnlichen Rechnungen und deren Korrekturen ausgeblendet", () => {
    expect(stand({ corrects: null, correctionBasis: null })).toBe("");
    expect(stand({ corrects: { number: "R-1", issueDate: "2026-06-01" } })).toBe("");
  });
});
