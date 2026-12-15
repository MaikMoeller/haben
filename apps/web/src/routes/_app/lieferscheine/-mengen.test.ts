import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ConfirmedLines, type Line } from "./-mengen.tsx";

const line = (patch: Partial<Line>) =>
  ({
    position: 1,
    description: "Montage",
    unit: "Kilogramm",
    ordered: 9_999_999,
    delivered: 9_999_999,
    quantity: 0,
    addedDetail: "",
    baseDetail: "",
    ...patch,
  }) as Line;

const html = (lines: Line[]) =>
  renderToStaticMarkup(
    createElement(ConfirmedLines, {
      lines,
      mengen: lines.map(() => "0"),
      setMengen: () => {},
      zusatz: lines.map(() => ""),
      setZusatz: () => {},
      error: () => undefined,
      zusatzError: () => undefined,
    }),
  );

/* Review #3189 (Codex): Werte und Beschreibung aus der Bestätigung in den festen Zeilen */
it("lässt die Einheit unter der Zahl umbrechen, statt dass lange Mengen sich überlagern", () => {
  const out = html([line({})]);
  expect(out).not.toContain(" Kilogramm");
  expect(out).toContain("9.999,999");
});

it("zeigt die Beschreibung aus der Bestätigung formatiert wie im Beleg", () => {
  const out = html([line({ baseDetail: "*Montage* vor Ort" })]);
  expect(out).toContain("<strong>Montage</strong>");
  expect(out).not.toContain("*Montage*");
});
