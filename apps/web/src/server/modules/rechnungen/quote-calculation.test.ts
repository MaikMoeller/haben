import { describe, expect, it } from "vitest";
import { selectedLines } from "./confirmation-selection.ts";
import { orderLines } from "./quote-calculation.ts";
import type { QuoteLine } from "./quote-draft-schema.ts";

describe("Auftrag aus einem gegliederten Angebot", () => {
  const z = (position: number, layout: Partial<QuoteLine> = {}) =>
    ({ position, kind: null, recurring: null, heading: "", subtotalAfter: false, quantity: 1000, ...layout }) as QuoteLine;
  const keller = z(1, { heading: "Keller" });
  const bad = z(2, { kind: "optional", heading: "Bad", subtotalAfter: true });
  const dach = z(4, { heading: "Dach" });
  const gegliedert = { groupedNumbering: true };
  const zwischensummen = (lines: QuoteLine[]) => lines.map((line) => [line.position, line.subtotalAfter]);

  it("gibt dem Keller keine Zwischensumme wegen einer laufenden Position, die nicht in den Auftrag kommt", () => {
    expect(zwischensummen(orderLines(gegliedert, [keller, bad, z(3, { recurring: true }), dach], []))).toEqual([
      [1, false],
      [4, false],
    ]);
  });

  it("schließt den Keller vor angehängten Zeilen, wenn ein ganzer Abschnitt dazwischen wegfällt", () => {
    const offen = z(3, { kind: "optional", heading: "Dach" });
    const mitAngehaengter = (lines: QuoteLine[], layout = {}) => zwischensummen(orderLines(gegliedert, lines, [], undefined, [layout]));
    expect(mitAngehaengter([keller, bad])).toEqual([[1, true]]);
    expect(mitAngehaengter([keller, bad, offen])).toEqual([[1, true]]);
    expect(mitAngehaengter([keller, bad], { heading: "Geräte" })).toEqual([[1, false]]);
    // Fällt kein Abschnitt weg, setzen sie den letzten fort
    expect(mitAngehaengter([keller])).toEqual([[1, false]]);
    expect(mitAngehaengter([])).toEqual([]);
  });

  it("gibt dem Keller keine Zwischensumme wegen einer Position, die in der Teilmenge fehlt", () => {
    const lines = [keller, bad, z(3), dach];
    const teilmenge = (positions: number[]) => positions.map((position) => ({ position, quantity: 500 }));
    expect(zwischensummen(selectedLines(gegliedert, lines, [], teilmenge([1, 4])))).toEqual([
      [1, false],
      [4, false],
    ]);
    expect(zwischensummen(selectedLines(gegliedert, lines, [], teilmenge([1, 3])))).toEqual([
      [1, true],
      [3, false],
    ]);
  });
});
