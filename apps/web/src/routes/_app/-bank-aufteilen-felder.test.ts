import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SplitTargetField } from "./-bank-aufteilen-felder.tsx";

/* „Privat“ ist je nach Vorzeichen des Teils Entnahme oder Einlage, nicht nach dem des ganzen Umsatzes (#4566) */

const directKinds = [{ value: "privat" as const, name: "Privat", label: "Privat (2100)", konten: { eingang: "2180", ausgang: "2100" } }];

const auswahl = (amount: number | null, umsatz: number) =>
  renderToStaticMarkup(
    createElement(SplitTargetField, { index: 0, target: "", candidates: [], directKinds, amount: amount ?? umsatz, error: undefined, onChange: () => {} }),
  );

describe("Konto je Teil einer Aufteilung", () => {
  it("richtet sich nach dem Vorzeichen des Teils", () => {
    expect(auswahl(-50_00, 1000_00)).toContain("Privat (2100)");
    expect(auswahl(50_00, -1000_00)).toContain("Privat (2180)");
  });

  it("gilt ohne Betrag für die Richtung des Umsatzes", () => {
    expect(auswahl(null, 1000_00)).toContain("Privat (2180)");
  });
});
