import { describe, expect, it } from "vitest";
import { einheitenAus, zeilenAus } from "../../../lib/positionszeilen.ts";
import { freeLine, freeLineErrors, freeLinesInput } from "./-freie-positionen.tsx";

/* Positionen des freien Lieferscheins (#390): Menge über 0 schon im Browser, sonst fiele die Position beim Festschreiben still weg */

describe("freeLineErrors", () => {
  it("verlangt Bezeichnung und eine Menge über 0, nimmt 0,5", () => {
    const lines = [
      { ...freeLine(), description: "Messgerät MX-200", quantity: "0" },
      { ...freeLine(), description: "  ", quantity: "0,5" },
      { ...freeLine(), description: "Kabel", quantity: "abc" },
    ];
    const fehler = freeLineErrors(lines);
    // Ohne Beispiel wie im Rechnungseditor: Das Feld zeigt die Form schon
    expect(fehler.m0).toBe("Menge muss eine Zahl über 0 sein.");
    expect(fehler.b0).toBeNull();
    expect(fehler.b1).toBe("Bezeichnung fehlt.");
    expect(fehler.m1).toBeNull();
    expect(fehler.m2).toBe("Menge muss eine Zahl über 0 sein.");
    expect(freeLinesInput([lines[1]!])[0]).toMatchObject({ description: "", quantity: 500 });
  });

  it("meldet wie im Rechnungseditor eine leere und eine zu große Menge", () => {
    const fehler = freeLineErrors([
      { ...freeLine(), description: "Kabel", quantity: "" },
      { ...freeLine(), description: "Kabel", quantity: "2.000.000" },
    ]);
    expect(fehler.m0).toBe("Menge fehlt.");
    expect(fehler.m1).toMatch(/^Menge darf höchstens .* sein\.$/);
  });
});

describe("Gliederung aus der Rechnung", () => {
  it("zeigt die Überschrift und speichert Überschrift und Zwischensumme unverändert", () => {
    const [mitGruppe, ohne] = [
      freeLine({ description: "Rohbau", quantity: 1000, heading: "Bauabschnitt 1", subtotalAfter: true }),
      freeLine({ description: "Dach", quantity: 2000, heading: "" }),
    ];
    expect(mitGruppe).toMatchObject({ heading: "Bauabschnitt 1", subtotalAfter: true });
    expect(ohne.heading).toBeNull();
    expect(freeLinesInput([mitGruppe, ohne])).toEqual([
      expect.objectContaining({ heading: "Bauabschnitt 1", subtotalAfter: true }),
      expect.not.objectContaining({ heading: expect.anything() }),
    ]);
  });

  it("zeigt und speichert die Textzeile; eine leere fällt weg (#1210)", () => {
    const mit = freeLine({ description: "Rohbau", quantity: 1000, textAfter: "Lieferung in zwei Teilen" });
    const ohne = freeLine({ description: "Dach", quantity: 1000 });
    expect([mit.textAfter, ohne.textAfter]).toEqual(["Lieferung in zwei Teilen", null]);
    const gespeichert = freeLinesInput([mit, ohne, { ...ohne, textAfter: " " }]);
    expect(gespeichert.map((line) => ("textAfter" in line ? line.textAfter : null))).toEqual(["Lieferung in zwei Teilen", null, null]);
  });

  it("endet die Gruppe an der Zwischensumme aus der Rechnung: die Position danach wandert nicht mit (Review #3189)", () => {
    const lines = [
      freeLine({ description: "Rohbau", quantity: 1000, heading: "Bauabschnitt 1", subtotalAfter: true }),
      freeLine({ description: "Nachtrag", quantity: 1000 }),
    ];
    const zeilen = zeilenAus(lines);
    expect(zeilen.map((zeile) => zeile.art)).toEqual(["ueberschrift", "position", "zwischensumme", "position"]);
    // Je Zeile ein Block: Die Gruppe ist eine Einheit, die Position danach eine eigene
    const { einheiten } = einheitenAus(
      zeilen,
      zeilen.map((_, i) => ({ start: i, length: 1 })),
    );
    expect(einheiten).toHaveLength(2);
  });

  it("lässt eine leere Überschrift beim Speichern weg", () => {
    expect(freeLinesInput([{ ...freeLine(), description: "Kabel", heading: "  " }])[0]).not.toHaveProperty("heading");
  });
});
