import { describe, expect, it } from "vitest";
import { flaecheAendern, flaecheAusAllocation, flaecheFehler } from "./-beleg-flaeche.ts";
import { positionenAusDetail } from "./-beleg-laden.ts";
import { aenderePositionen, positionenFuerSpeichern, type PositionState } from "./-beleg-positionen.ts";
import { neuePositionenWieVorige } from "./-beleg-positionen-vorige.ts";
import { anteilFehler, entnahme, neuerAnteil } from "./-beleg-privatanteil.ts";

// Privatanteil nach Fläche im Belegformular (#2721): Miete 1.150,00 € zu 0 %, 14,77 von 80,42 qm betrieblich

const flaeche = { business: "14,77", total: "80,42" };
const miete = { category: "miete", ownAccountId: null, description: "Miete Dezember", taxRate: 0, net: 115_000, tax: 0, originalNet: null };

/** Position Miete mit Unterzeile nach Fläche, wie das Menü sie anlegt und die Felder sie füllen */
function mitFlaeche(f = flaeche): PositionState[] {
  const [position] = positionenAusDetail([miete], [], false, "brutto");
  return [position!, { ...neuerAnteil(position!.key, 99, "", 0), ...flaecheAendern(f) }];
}

describe("Privatanteil nach Fläche im Formular (#2721)", () => {
  it("rechnet aus der Fläche 81,63 % privat, 938,75 € Entnahme", () => {
    const [position, anteil] = mitFlaeche();
    expect(anteil!.prozent).toBe("81,63");
    expect(entnahme(position!, anteil!, "brutto")).toEqual({ net: 93_875, tax: 0 });
  });

  it("speichert die Fläche in Tausendstel an der Entnahme", () => {
    expect(positionenFuerSpeichern(mitFlaeche(), "brutto")).toEqual([
      expect.objectContaining({ category: "miete", net: 21_125, parentId: null }),
      expect.objectContaining({ category: "privatentnahme", net: 93_875, parentId: 1, allocation: { kind: "area", business: 14_770, total: 80_420 } }),
    ]);
  });

  it("rundet zwei Positionen desselben Satzes einmal aus der Summe (#3035)", () => {
    // Zwei Mieten à 12,08 € brutto zu 19 %, jede mit 15 von 80 qm betrieblich (81,25 % privat): je Position 9,82 €
    // Entnahme, über die Summe 9,81 €
    const achtel = { business: "15", total: "80" };
    const [erste, zweite] = positionenAusDetail(
      [
        { ...miete, description: "Miete Januar", taxRate: 1900, net: 1_015, tax: 193 },
        { ...miete, description: "Miete Februar", taxRate: 1900, net: 1_015, tax: 193 },
      ],
      [],
      false,
      "brutto",
    );
    const positionen = [
      erste!,
      { ...neuerAnteil(erste!.key, 98, "", 1900), ...flaecheAendern(achtel) },
      zweite!,
      { ...neuerAnteil(zweite!.key, 99, "", 1900), ...flaecheAendern(achtel) },
    ];
    const entnahmen = positionenFuerSpeichern(positionen, "brutto").filter((p) => p.category === "privatentnahme");
    expect(entnahmen.map((p) => [p.net, p.tax])).toEqual([
      [825, 157],
      [824, 157],
    ]);
  });

  it("speichert ein gewöhnliches „davon privat“ ohne Fläche", () => {
    const [position] = positionenAusDetail([miete], [], false, "brutto");
    const zeilen = positionenFuerSpeichern([position!, neuerAnteil(position!.key, 99, "80", 0)], "brutto");
    expect(zeilen[1]).toEqual(expect.objectContaining({ allocation: null }));
  });

  it("öffnet eine gespeicherte Entnahme mit Fläche wieder als Zeile nach Fläche, mit ihren Beträgen", () => {
    const allocation = { kind: "area" as const, business: 14_770, total: 80_420 };
    const geladen = positionenAusDetail(
      [
        { ...miete, net: 21_125 },
        { ...miete, category: "privatentnahme", description: "", net: 93_875, parentId: 1, allocation },
      ],
      [],
      false,
      "brutto",
    );
    expect(geladen.map((p) => [p.category, p.betrag, p.prozent, p.flaeche ?? null, p.privatBetrag])).toEqual([
      ["miete", "1.150,00", "", null, null],
      ["privatentnahme", "", "81,63", flaeche, null],
    ]);
    // Ohne die Fläche wäre es ein Betrag ohne ganzen Prozentsatz (#2623); mit ihr bleibt nichts „als Betrag“
    expect(entnahme(geladen[0]!, geladen[1]!, "brutto")).toEqual({ net: 93_875, tax: 0 });
  });

  it.each([
    { business: 10_000, betrieb: 0, privat: 5 },
    { business: 91_000, betrieb: 5, privat: 0 },
  ])("behält die gespeicherte Fläche beim erneuten Speichern von 0,05 GBP ($business)", ({ business, betrieb, privat }) => {
    const allocation = { kind: "area", business, total: 100_000 } as const;
    const geladen = positionenAusDetail(
      [
        { ...miete, net: 0, originalNet: betrieb },
        { ...miete, category: "privatentnahme", net: 0, originalNet: privat, parentId: 1, allocation },
      ],
      [{ taxRate: 0, net: 0, tax: 0, originalNet: 5, originalTax: 0 }],
      true,
      "brutto",
    );
    expect(positionenFuerSpeichern(geladen, "brutto")).toEqual([
      expect.objectContaining({ category: "miete", net: betrieb, parentId: null }),
      expect.objectContaining({ category: "privatentnahme", net: privat, parentId: 1, allocation }),
    ]);
  });

  it("eine andere Fläche rechnet die Entnahme neu, statt die gespeicherten Beträge zu behalten", () => {
    const allocation = { kind: "area" as const, business: 14_770, total: 80_420 };
    const geladen = positionenAusDetail(
      [
        { ...miete, net: 21_125 },
        { ...miete, category: "privatentnahme", description: "", net: 93_875, parentId: 1, allocation },
      ],
      [],
      false,
      "brutto",
    );
    const neu = aenderePositionen(geladen, geladen[1]!.key, flaecheAendern({ business: "16,2", total: "80,42" }), "brutto");
    // 16,2 von 80,42 qm = 20,1442 %, aufgerundet 20,15 %, privat 79,85 %
    expect(neu[1]!.prozent).toBe("79,85");
    expect(entnahme(neu[0]!, neu[1]!, "brutto")).toEqual({ net: 91_828, tax: 0 });
  });

  it.each([
    [{ business: "", total: "80,42" }, "Trag beide Flächen in qm ein, etwa 14,77 von 80,42."],
    [{ business: "14,77", total: "abc" }, "Trag beide Flächen in qm ein, etwa 14,77 von 80,42."],
    [{ business: "0", total: "80,42" }, "Ohne betriebliche Fläche ist alles privat. Wähle dann als Kategorie Privatentnahme."],
    [{ business: "80,42", total: "80,42" }, "Die betriebliche Fläche muss kleiner sein als die ganze. Ist alles betrieblich, entferne die Zeile."],
    [{ business: "99,999", total: "100" }, "Aufgerundet ist die Fläche ganz betrieblich. Entferne dann den Privatanteil."],
  ])("meldet %o", (f, meldung) => {
    expect(flaecheFehler(f)).toBe(meldung);
    const [position, anteil] = mitFlaeche(f);
    expect(anteilFehler(position, anteil!, "brutto")).toBe(meldung);
    expect(anteil!.prozent).toBe("");
  });

  it("meldet eine beschriebene Position ohne Betrag, statt die Flächen beim Speichern zu verlieren", () => {
    const [position, anteil] = mitFlaeche();
    const ohne = { ...position!, betrag: "", net: null, tax: null };
    expect(anteilFehler(ohne, anteil!, "brutto")).toBe("Trag den Betrag der Position ein, dann rechnet die Fläche die Entnahme.");
    // Eine leere, von „Position hinzufügen“ angelegte Position bleibt still
    expect(anteilFehler({ ...ohne, description: "" }, anteil!, "brutto")).toBeNull();
  });

  it("meldet die Fläche unter einer Kategorie ohne Anteil nach Fläche und nennt sie (#2853)", () => {
    const [position, anteil] = mitFlaeche();
    expect(anteilFehler({ ...position!, category: "telefon" }, anteil!, "brutto")).toBe(
      "Für Telefon gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer. Entferne die Zeile.",
    );
  });

  it("nimmt die Fläche unter dem Arbeitszimmer (#2853)", () => {
    const [position, anteil] = mitFlaeche();
    expect(anteilFehler({ ...position!, category: "arbeitszimmer" }, anteil!, "brutto")).toBeNull();
  });

  it("Position hinzufügen übernimmt die Fläche der vorigen", () => {
    const neu = neuePositionenWieVorige(mitFlaeche(), 0);
    expect(neu.map((p) => [p.category, p.flaeche ?? null, p.prozent])).toEqual([
      ["miete", null, ""],
      ["privatentnahme", flaeche, "81,63"],
    ]);
  });

  it("liest eine gespeicherte Fläche ab 1.000 qm wieder", () => {
    const text = flaecheAusAllocation({ kind: "area", business: 1_250_500, total: 2_000_000 })!;
    expect(text).toEqual({ business: "1.250,5", total: "2.000" });
    expect(flaecheAendern(text).prozent).toBe("37,47");
  });
});
