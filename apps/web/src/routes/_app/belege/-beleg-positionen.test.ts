import { describe, expect, it } from "vitest";
import {
  aenderePosition,
  aenderePositionen,
  beruehrteSaetze,
  istAnteil,
  neuePosition,
  positionenFuerSpeichern,
  restFehlt,
  restPosition,
  restSteuerAusgleich,
  restZumBeleg,
  saetzeDerPositionen,
  wechsleBasis,
  type PositionState,
} from "./-beleg-positionen.ts";
import { abweichendeSteuer, positionenAusDetail } from "./-beleg-laden.ts";
import { neuerAnteil } from "./-beleg-privatanteil.ts";

// Beispiel aus dem Entwurf (#1975): Funknetz-Rechnung über 45,90 €, drei Positionen zu 19 %
const gespeichert = [
  { category: "telefon", ownAccountId: null, description: "Tarif Business M", taxRate: 1900, net: 2_940, tax: 559, originalNet: null },
  { category: "internet", ownAccountId: null, description: "Datenoption 10 GB", taxRate: 1900, net: 832, tax: 158, originalNet: null },
  { category: "telefon", ownAccountId: null, description: "Verbindungen Ausland", taxRate: 1900, net: 85, tax: 16, originalNet: null },
];

describe("Positionen des Belegformulars (#1975)", () => {
  it("lädt gespeicherte Positionen brutto, wie gebucht, und behält das Netto", () => {
    const p = positionenAusDetail(gespeichert, [], false, "brutto");
    expect(p.map((x) => [x.betrag, x.net])).toEqual([
      ["34,99", 2_940],
      ["9,90", 832],
      ["1,01", 85],
    ]);
    expect(positionenFuerSpeichern(p, "brutto").map((x) => x.net)).toEqual([2_940, 832, 85]);
  });

  it("rechnet aus dem Brutto das Netto; ein anderer Satz behält das Brutto", () => {
    const [erste] = positionenAusDetail(gespeichert, [], false, "brutto");
    const neu = aenderePosition(erste!, { betrag: "45,90" }, "brutto");
    expect(neu.net).toBe(3_857);
    expect(aenderePosition(neu, { taxRate: 700 }, "brutto")).toMatchObject({ betrag: "45,90", net: 4_290 });
    // Netto bleibt beim Satzwechsel das Netto
    expect(aenderePosition({ ...neu, betrag: "38,57" }, { taxRate: 700 }, "netto").net).toBe(3_857);
    expect(aenderePosition(neu, { betrag: "abc" }, "brutto").net).toBeNull();
  });

  it("Privatentnahme ohne Verweis ist eine eigene Position, keine Unterzeile der vorigen", () => {
    // Ganz privater Beleg oder Entnahme aus der Zeit vor dem Verweis (docs/adr/positionen-parent-id.md)
    const ohne = positionenAusDetail(
      [gespeichert[0]!, { category: "privatentnahme", ownAccountId: null, description: "Privat", taxRate: 1900, net: 500, tax: 95, originalNet: null }],
      [],
      false,
      "brutto",
    );
    expect(ohne.map((p) => [p.category, p.parentKey, istAnteil(p)])).toEqual([
      ["telefon", null, false],
      ["privatentnahme", null, false],
    ]);
    // Mit Verweis bleibt sie die Unterzeile ihrer Position
    const mit = positionenAusDetail([gespeichert[0]!, { ...gespeichert[0]!, category: "privatentnahme", net: 500, tax: 95, parentId: 1 }], [], false, "brutto");
    expect(mit.map(istAnteil)).toEqual([false, true]);
    // Eine neue Position nach einer ganz privaten übernimmt deren Kategorie
    expect(neuePosition(ohne.slice(1), 1900).category).toBe("privatentnahme");
  });

  it("Position mit Privatanteil wird ganz privat: der Anteil geht in ihr auf", () => {
    const [tarif, anteil] = positionenAusDetail(
      [gespeichert[0]!, { ...gespeichert[0]!, category: "privatentnahme", net: 1_960, tax: 372, parentId: 1 }],
      [],
      false,
      "brutto",
    );
    const neu = aenderePositionen([tarif!, anteil!], tarif!.key, { category: "privatentnahme" }, "brutto");
    // 29,40 € + 19,60 € netto, eine Entnahme ohne Verweis; die Datenbank lässt keine Entnahme unter einer Entnahme zu
    expect(neu.map((p) => [p.category, p.net, p.betrag, p.parentKey, p.tax])).toEqual([["privatentnahme", 4_900, "58,31", null, null]]);
  });

  it("wechselt brutto und netto ohne das Netto zu ändern", () => {
    const p = positionenAusDetail(gespeichert, [], false, "brutto");
    const netto = wechsleBasis(p, "netto");
    expect(netto.map((x) => x.betrag)).toEqual(["29,40", "8,32", "0,85"]);
    expect(netto.map((x) => x.net)).toEqual([2_940, 832, 85]);
  });

  it("Summen je Satz mit Steuer laut Beleg; Rest zum Gesamt", () => {
    const p = positionenAusDetail(gespeichert, [], false, "brutto");
    const saetze = saetzeDerPositionen(p, {}, "brutto");
    expect(saetze).toEqual([{ taxRate: 1900, net: 3_857, tax: 733, berechnet: 733 }]);
    expect(restZumBeleg(saetze, "45,90", false)).toBe(0);
    expect(restZumBeleg(saetze, "", false)).toBeNull();
    // Nur Tarif: 10,91 € nicht verteilt
    expect(restZumBeleg(saetzeDerPositionen(p.slice(0, 1), {}, "brutto"), "45,90", false)).toBe(1_091);
    // Steuer laut Beleg überschreibt die gerechnete
    expect(saetzeDerPositionen(p, { 1900: "7,34" }, "brutto")![0]).toMatchObject({ tax: 734, berechnet: 733 });
    // § 13b: Gesamt ohne Steuer
    expect(restZumBeleg(saetze, "38,57", true)).toBe(0);
  });

  it("brutto eingegeben ergibt die Summe das Brutto, auch wenn die Steuer aus dem Netto einen Cent anders wäre", () => {
    const [p] = positionenAusDetail(gespeichert.slice(0, 1), [], false, "brutto");
    const tanken = aenderePosition(aenderePosition(p!, { betrag: "119,00" }, "brutto"), { taxRate: 700 }, "brutto");
    // 119,00 € zu 7 %: 111,21 € netto; aus dem Netto gerechnet wären es 7,78 €, dann fehlte ein Cent
    expect(saetzeDerPositionen([tanken], {}, "brutto")).toEqual([{ taxRate: 700, net: 11_121, tax: 779, berechnet: 779 }]);
    expect(saetzeDerPositionen([tanken], {}, "netto")).toEqual([{ taxRate: 700, net: 11_121, tax: 778, berechnet: 778 }]);
  });

  it("neue Position übernimmt Kategorie und Satz der letzten Position, nicht die eines Privatanteils", () => {
    const p: PositionState[] = [
      ...positionenAusDetail(gespeichert.slice(0, 1), [], false, "brutto"),
      { ...neuePosition([], 1900), category: "privatentnahme", parentKey: 1 },
    ];
    expect(neuePosition(p, 1900)).toMatchObject({ category: "telefon", taxRate: 1900, betrag: "", parentKey: null });
    expect(neuePosition([], 700)).toMatchObject({ category: "", taxRate: 700 });
  });

  it("Rest als Position schließt die Lücke, mit und ohne Steuer laut Beleg", () => {
    const p = positionenAusDetail(gespeichert.slice(0, 1), [], false, "brutto");
    const offen = () => false;
    // Steuer folgt den Positionen: 10,91 € brutto, Netto und Steuer aufgeteilt
    const brutto = restPosition(p, 1900, 1_091, "brutto", offen);
    expect(brutto).toMatchObject({ category: "telefon", betrag: "10,91", net: 917 });
    expect(restZumBeleg(saetzeDerPositionen([...p, brutto], {}, "brutto"), "45,90", false)).toBe(0);
    expect(restPosition(p, 1900, 1_091, "netto", offen)).toMatchObject({ betrag: "9,17", net: 917 });
    // Steuer laut Beleg steht fest: der ganze Rest ist Netto
    const steuer = { 1900: "7,33" };
    const vorher = restZumBeleg(saetzeDerPositionen(p, steuer, "brutto"), "45,90", false)!;
    const fest = restPosition(p, 1900, vorher, "brutto", () => true);
    expect(restZumBeleg(saetzeDerPositionen([...p, fest], steuer, "brutto"), "45,90", false)).toBe(0);
    const festNetto = restPosition(wechsleBasis(p, "netto"), 1900, vorher, "netto", () => true);
    expect(restZumBeleg(saetzeDerPositionen([...wechsleBasis(p, "netto"), festNetto], steuer, "netto"), "45,90", false)).toBe(0);
  });

  it("speichert ohne leere Zeilen; eine Position mit „davon privat“ geht als Rest und Entnahme mit Verweis", () => {
    const [tarif] = positionenAusDetail(gespeichert.slice(0, 1), [], false, "brutto");
    const anteil = neuerAnteil(tarif!.key, 99, "40");
    const leer = neuePosition([tarif!], 1900);
    const liste = positionenFuerSpeichern([leer, tarif!, anteil], "brutto");
    // 34,99 € zu 40 %: 14,00 € privat (11,76 € + 2,24 €), betrieblich bleiben 17,64 € netto (#2303)
    expect(liste.map((x) => [x.category, x.net, x.tax, x.parentId])).toEqual([
      ["telefon", 1_764, null, null],
      ["privatentnahme", 1_176, 224, 1],
    ]);
  });

  it("Fremdwährung: das Netto laut Beleg, die Entnahme als Unterzeile mit Prozentsatz", () => {
    const p = positionenAusDetail(
      [
        { category: "software", ownAccountId: null, description: "Lizenz", taxRate: 0, net: 8_100, tax: 0, originalNet: 9_000 },
        { category: "privatentnahme", ownAccountId: null, description: "", taxRate: 0, net: 900, tax: 0, originalNet: 1_000, parentId: 1 },
      ],
      [],
      true,
      "netto",
    );
    expect(p.map((x) => [x.betrag, x.net, x.prozent, x.fest, x.parentKey === p[0]!.key])).toEqual([
      ["100,00", 10_000, "", null, false],
      ["", 0, "10", { net: 1_000, tax: null }, true],
    ]);
    expect(positionenFuerSpeichern(p, "netto").map((x) => [x.category, x.net, x.parentId])).toEqual([
      ["software", 9_000, null],
      ["privatentnahme", 1_000, 1],
    ]);
  });

  it("gibt das eigene Konto je Position weiter, leer als null", () => {
    const [a, b] = positionenAusDetail(gespeichert.slice(0, 2), [], false, "netto");
    expect(positionenFuerSpeichern([{ ...a!, ownAccountId: "konto-a" }, b!], "netto").map((x) => x.ownAccountId)).toEqual(["konto-a", null]);
  });

  it("Kostenstellen je Position: geladen, an die neue Position weitergegeben und gespeichert (#313)", () => {
    const [a] = positionenAusDetail([{ ...gespeichert[0]!, kost1Id: "kst-1" }], [], false, "brutto");
    expect(a).toMatchObject({ kost1Id: "kst-1", kost2Id: "" });
    expect(neuePosition([a!], 1900)).toMatchObject({ kost1Id: "kst-1" });
    expect(positionenFuerSpeichern([a!], "brutto").map((p) => [p.kost1Id, p.kost2Id])).toEqual([["kst-1", null]]);
  });

  describe("Neu geöffnet (Review #2463)", () => {
    const lizenz = { category: "software", ownAccountId: null, description: "Lizenz", taxRate: 700, net: 11_121, tax: 779, originalNet: null };
    const satz = { taxRate: 700, net: 11_121, tax: 779, originalNet: null, originalTax: null };

    it("von Hand brutto erfasst (119,00 € zu 7 %): Brutto bleibt, die Steuer folgt weiter dem Betrag", () => {
      const p = positionenAusDetail([lizenz], [satz], false, "brutto");
      expect(p[0]!.betrag).toBe("119,00");
      expect(abweichendeSteuer([lizenz], [satz], false, false)).toEqual([]);
      const neu = aenderePositionen(p, p[0]!.key, { betrag: "214,00" }, "brutto");
      expect(saetzeDerPositionen(neu, {}, "brutto")![0]).toMatchObject({ net: 20_000, tax: 1_400 });
    });

    it("eine eingetippte Steuer, die weder netto noch brutto herauskommt, bleibt laut Beleg", () => {
      expect(abweichendeSteuer([{ ...lizenz, tax: 780 }], [{ ...satz, tax: 780 }], false, false)).toHaveLength(1);
      // Ausgelesen steht sie immer da
      expect(abweichendeSteuer([lizenz], [satz], false, true)).toHaveLength(1);
    });

    it("Fremdwährung brutto erfasst: 119,00 USD bleiben 119,00, die Steuer des Satzes verteilt sich nach Netto", () => {
      const usd = { ...lizenz, net: 10_000, tax: 700, originalNet: 11_121 };
      const usdSatz = { taxRate: 700, net: 10_000, tax: 700, originalNet: 11_121, originalTax: 779 };
      expect(positionenAusDetail([usd], [usdSatz], true, "brutto")[0]).toMatchObject({ betrag: "119,00", net: 11_121 });
      expect(abweichendeSteuer([usd], [usdSatz], true, false)).toEqual([]);
    });

    it("festgeschriebener Altbeleg in Fremdwährung ohne Zeilen: das Netto des Satzes statt 0", () => {
      const alt = { ...lizenz, taxRate: 1900, net: 10_000, tax: 1_900, originalNet: null };
      const altSatz = { taxRate: 1900, net: 10_000, tax: 1_900, originalNet: 11_000, originalTax: 2_090 };
      expect(positionenAusDetail([alt], [altSatz], true, "brutto")[0]).toMatchObject({ betrag: "130,90", net: 11_000 });
    });

    it("Privatanteile stehen hinter ihrer Position, auch wenn die Auslesung sie ans Ende setzt", () => {
      const anteil = (parentId: number, taxRate: number) => ({ ...lizenz, category: "privatentnahme", description: "", taxRate, net: 100, tax: 7, parentId });
      const p = positionenAusDetail([lizenz, { ...lizenz, taxRate: 1900 }, anteil(1, 700), anteil(2, 1900)], [], false, "netto");
      expect(p.map((x) => [x.category, x.taxRate])).toEqual([
        ["software", 700],
        ["privatentnahme", 700],
        ["software", 1900],
        ["privatentnahme", 1900],
      ]);
      expect(p[1]!.parentKey).toBe(p[0]!.key);
      // Seine eigene Steuer behält ein Anteil auch ohne Verweis (docs/adr/privatanteil-rundung.md)
      expect(positionenAusDetail([lizenz, { ...anteil(1, 700), parentId: null }], [], false, "netto")[1]!.tax).toBe(7);
    });
  });

  it("ein anderer Satz gilt auch für den Privatanteil der Position", () => {
    const [haupt, anteil] = positionenAusDetail(
      [
        { category: "telefon", ownAccountId: null, description: "", taxRate: 700, net: 1_000, tax: 70, originalNet: null },
        { category: "privatentnahme", ownAccountId: null, description: "", taxRate: 700, net: 200, tax: 14, originalNet: null, parentId: 1 },
      ],
      [],
      false,
      "netto",
    );
    const neu = aenderePositionen([haupt!, anteil!], haupt!.key, { taxRate: 1900 }, "netto");
    expect(neu.map((p) => [p.taxRate, p.tax])).toEqual([
      [1900, null],
      [1900, null],
    ]);
    expect(beruehrteSaetze(haupt, { taxRate: 1900 })).toEqual([700, 1900]);
    expect(beruehrteSaetze(haupt, { description: "x" })).toEqual([]);
  });

  it("Rest als Position netto: aufs Cent, wo es geht, sonst gleicht die Steuer des Satzes aus", () => {
    const offen = () => false;
    // 10,70 € zu 7 %: 10,00 € netto, 0,70 € Steuer
    const glatt = restPosition([], 700, 1_070, "netto", offen);
    expect(glatt.net).toBe(1_000);
    expect(restSteuerAusgleich([], glatt, 1_070, {}, "netto")).toBe(0);
    // 119,00 € zu 7 %: kein Netto passt (111,21 € ergeben 118,99 €), ein Cent fehlt in der Steuer
    const krumm = restPosition([], 700, 11_900, "netto", offen);
    expect(krumm.net! + 778 + restSteuerAusgleich([], krumm, 11_900, {}, "netto")).toBe(11_900);
  });
});

// Review #2463: Wird eine Position mit Privatanteil ganz privat, bleibt das Brutto laut Beleg stehen
describe("Ganz privat aus Position mit Anteil (Review #2463)", () => {
  it("brutto eingegeben ändert sich die Summe nicht um einen Cent", () => {
    // 100,00 € zu 19 %, davon 20 % privat: 80,00 € (67,23 € + 12,77 €) und 20,00 € (16,81 € + 3,19 €)
    const geladen = positionenAusDetail(
      [
        { category: "telefon", ownAccountId: null, description: "Handy", taxRate: 1900, net: 6_723, tax: 1_277, originalNet: null },
        { category: "privatentnahme", ownAccountId: null, description: "privat", taxRate: 1900, net: 1_681, tax: 319, originalNet: null, parentId: 1 },
      ],
      [],
      false,
      "brutto",
    );
    expect(saetzeDerPositionen(geladen, {}, "brutto")!.map((s) => s.net + s.tax)).toEqual([10_000]);
    const ganz = aenderePositionen(geladen, geladen[0]!.key, { category: "privatentnahme" }, "brutto");
    expect(ganz.map((p) => p.betrag)).toEqual(["100,00"]);
    expect(saetzeDerPositionen(ganz, {}, "brutto")!.map((s) => s.net + s.tax)).toEqual([10_000]);
  });

  it("mit unlesbarem Betrag geht der Anteil ebenso in der Position auf: sie trägt ihren ganzen Betrag (davon privat)", () => {
    const [tarif, anteil] = positionenAusDetail(
      [gespeichert[0]!, { ...gespeichert[0]!, category: "privatentnahme", net: 1_960, tax: 372, parentId: 1 }],
      [],
      false,
      "brutto",
    );
    const unlesbar = aenderePositionen([tarif!, anteil!], tarif!.key, { betrag: "34,9x" }, "brutto");
    const neu = aenderePositionen(unlesbar, tarif!.key, { category: "privatentnahme" }, "brutto");
    expect(neu.map((p) => [p.category, p.parentKey, p.betrag])).toEqual([["privatentnahme", null, "34,9x"]]);
  });
});

// Review #2463: Die eigene Steuer gibt es nur an einer Privatentnahme (mitSteuer); wer die Kategorie wechselt, verliert sie
describe("Kategorie weg von der Privatentnahme (Review #2463)", () => {
  it("verwirft die eigene Steuer der Entnahme", () => {
    const [entnahme] = positionenAusDetail([{ ...gespeichert[0]!, category: "privatentnahme" }], [], false, "brutto");
    expect(entnahme!.tax).toBe(559);
    const buero = aenderePositionen([entnahme!], entnahme!.key, { category: "buero" }, "brutto");
    expect(buero.map((p) => [p.category, p.tax, p.net, p.betrag])).toEqual([["buero", null, 2_940, "34,99"]]);
  });
});

// Design-Prüfung #2463: Namen der Felder zählen nur Positionen; ein Privatanteil trägt die Nummer seiner Position
describe("Nummern der Positionen", () => {
  it("zählt Privatanteile nicht mit", async () => {
    const { positionsNummern } = await import("./-beleg-positionen-zellen.tsx");
    const [tarif, anteil, daten] = positionenAusDetail(
      [gespeichert[0]!, { ...gespeichert[0]!, category: "privatentnahme", net: 1_960, tax: 372, parentId: 1 }, gespeichert[1]!],
      [],
      false,
      "brutto",
    );
    const nummern = positionsNummern([tarif!, anteil!, daten!]);
    expect([nummern.get(tarif!.key), nummern.get(anteil!.key), nummern.get(daten!.key)]).toEqual([1, 1, 2]);
  });
});

// TDD-Review #2463 (Runde 3): Ganz privat aus Position mit Anteil, gespeichert und neu geöffnet
describe("Ganz privat aus Position mit Anteil nach dem Neuöffnen (TDD-Review #2463)", () => {
  it("brutto eingegeben steht nach dem Speichern keine Steuer laut Beleg, die niemand eingetragen hat", () => {
    const geladen = positionenAusDetail(
      [
        { category: "telefon", ownAccountId: null, description: "Handy", taxRate: 1900, net: 6_723, tax: 1_277, originalNet: null },
        { category: "privatentnahme", ownAccountId: null, description: "privat", taxRate: 1900, net: 1_681, tax: 319, originalNet: null, parentId: 1 },
      ],
      [],
      false,
      "brutto",
    );
    // Vorher, mit Position und Anteil, ist nichts abweichend
    expect(
      abweichendeSteuer(
        [
          { category: "telefon", ownAccountId: null, description: "Handy", taxRate: 1900, net: 6_723, tax: 1_277, originalNet: null },
          { category: "privatentnahme", ownAccountId: null, description: "privat", taxRate: 1900, net: 1_681, tax: 319, originalNet: null, parentId: 1 },
        ],
        [{ taxRate: 1900, net: 8_404, tax: 1_596, originalNet: null, originalTax: null }],
        false,
        false,
      ),
    ).toEqual([]);
    const ganz = aenderePositionen(geladen, geladen[0]!.key, { category: "privatentnahme" }, "brutto");
    const [satz] = saetzeDerPositionen(ganz, {}, "brutto")!;
    const [p] = positionenFuerSpeichern(ganz, "brutto");
    // Gespeichert, wie der Server es aus `positions` und `amounts` macht: die Steuer des Satzes trägt die eine Position
    const gespeichertGanz = [
      { category: p!.category, ownAccountId: null, description: p!.description, taxRate: 1900, net: p!.net, tax: satz!.tax, originalNet: null },
    ];
    const saetze = [{ taxRate: 1900, net: satz!.net, tax: satz!.tax, originalNet: null, originalTax: null }];
    expect(abweichendeSteuer(gespeichertGanz, saetze, false, false)).toEqual([]);
  });
});

// TDD-Review #2463 (Gegenprobe): Ansage nach dem Verschieben zählt wie die Namen der Felder, ohne Privatanteile
describe("Ansage nach dem Verschieben (TDD-Review #2463)", () => {
  it("nennt die Nummer der Position und die Zahl der Positionen ohne Privatanteile", async () => {
    const { verschobenAnsage } = await import("./-beleg-positionen-zellen.tsx");
    const [tarif, anteil, daten] = positionenAusDetail(
      [gespeichert[0]!, { ...gespeichert[0]!, category: "privatentnahme", net: 1_960, tax: 372, parentId: 1 }, gespeichert[1]!],
      [],
      false,
      "brutto",
    );
    expect(verschobenAnsage([daten!, tarif!, anteil!], daten!)).toBe("Verschoben, jetzt Position 1 von 2");
    expect(verschobenAnsage([daten!, tarif!, anteil!], tarif!)).toBe("Verschoben, jetzt Position 2 von 2");
  });

  it("Review #2463: Bei einer Gutschrift fehlt ein negativer Rest, ein positiver ist zu viel verteilt", () => {
    // −119,00 € laut Beleg, −59,50 € erfasst: Es fehlen −59,50 €
    expect(restFehlt(-5_950, -11_900)).toBe(true);
    expect(restFehlt(5_950, -11_900)).toBe(false);
    expect(restFehlt(5_950, 11_900)).toBe(true);
    expect(restFehlt(-5_950, 11_900)).toBe(false);
    // Der Rest kommt mit seinem Vorzeichen in die neue Position
    const neu = restPosition([], 1900, -5_950, "brutto", () => false);
    expect([neu.betrag, neu.net]).toEqual(["-59,50", -5_000]);
  });

  it("Review #2463: Satzwechsel im Brutto-Modus behält das Brutto der Position und der Unterzeile „davon privat“", () => {
    const geladen = positionenAusDetail(
      [
        { category: "telefon", ownAccountId: null, description: "Handy", taxRate: 1900, net: 8_403, tax: 1_597, originalNet: null },
        { category: "privatentnahme", ownAccountId: null, description: "privat", taxRate: 1900, net: 1_681, tax: 319, originalNet: null, parentId: 1 },
      ],
      [],
      false,
      "brutto",
    );
    const geaendert = aenderePositionen(geladen, geladen[0]!.key, { taxRate: 700 }, "brutto");
    // Brutto 120,00 € gesamt und 20,00 € privat bleiben beim Wechsel auf 7 % stehen
    expect(geaendert[0]!.betrag).toBe("120,00");
    expect(geaendert[1]!.privatBetrag).toBe("20,00");
    expect(geaendert[1]!.fest).toEqual({ net: 1_869, tax: 131 });
  });

  it("Review #2463: bei 50 Positionen fehlt „Position hinzufügen“ und „Rest als Position“, stattdessen steht die Grenze (DESIGN.md)", async () => {
    const { vi } = await import("vitest");
    vi.doMock("../../../lib/use-sortable-list.tsx", () => sortableListMock);
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { Positionen } = await import("./-beleg-positionen-tabelle.tsx");
    const render = (anzahl: number) => {
      const positionen = Array.from({ length: anzahl }, () => aenderePosition({ ...neuePosition([], 1900), category: "buero" }, { betrag: "1,19" }, "brutto"));
      const saetze = saetzeDerPositionen(positionen, {}, "brutto")!;
      const f = {
        fieldsDisabled: false,
        reverseCharge: null,
        basis: "brutto",
        chooseBasis: () => {},
        category: "buero",
        readOnly: false,
        locked: false,
        positionen,
        setPositionen: () => {},
        setDirty: () => {},
        updatePosition: () => {},
        removePositionen: () => {},
        steuerLautBeleg: {},
        zusatzSaetze: [],
        verworfeneSaetze: [],
        setSteuerLautBeleg: () => {},
        steuerGehalten: { current: new Set<number>() },
        gesamt: "100,00",
        setGesamt: () => {},
        rest: 10_000 - anzahl * 119,
        saetze,
        gross: anzahl * 119,
        euroGross: anzahl * 119,
        foreign: false,
        currencyCode: "EUR",
        error: () => undefined,
        documentDate: "2026-09-15",
        serviceFrom: "",
        serviceTo: "",
        averageTaxRateApplies: false,
        setAverageTaxRateApplies: () => {},
        touch: () => () => {},
        parsed: saetze,
      } as unknown as Parameters<typeof Positionen>[0]["f"];
      const data = {
        categories: [{ value: "buero", label: "Bürobedarf (4930)" }],
        entnahme: null,
        ownAccounts: [],
        kostenstellen: [],
        privateShares: {},
        positionHints: {},
        lautBeleg: null,
        issues: [],
        cancellation: null,
        cancellationIssues: [],
      } as unknown as Parameters<typeof Positionen>[0]["data"];
      return renderToStaticMarkup(createElement(Positionen, { f, data }));
    };
    const voll = render(50);
    expect(voll).not.toContain("Position hinzufügen");
    expect(voll).not.toContain("Rest als Position");
    expect(voll).toContain("Höchstens 50 Positionen.");
    const darunter = render(49);
    expect(darunter).toContain("Position hinzufügen");
    expect(darunter).toContain("Rest als Position");
    expect(darunter).not.toContain("Höchstens 50 Positionen.");
  });
});

function MockSortableList({ children }: { children: unknown }) {
  return children;
}

function MockSortableBlock({ children }: { children: (griff: unknown) => unknown }) {
  return children({ ref: () => {} });
}

const sortableListMock = {
  useSortableList: ({ items }: { items: { key: number }[] }) => ({
    blocks: items.map((item, i) => ({ id: String(item.key), start: i, length: 1 })),
    move: () => {},
    announcement: "",
  }),
  SortableList: MockSortableList,
  SortableBlock: MockSortableBlock,
};
