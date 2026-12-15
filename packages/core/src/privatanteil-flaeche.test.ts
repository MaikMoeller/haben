import { describe, expect, it } from "vitest";
import type { Millis } from "./invoice.ts";
import { roundHalfAwayFromZero } from "./money.ts";
import { allocationSchema, flaecheIssues, flaecheMoeglich, flaechenRechnung, flaechenSatz, flaechenTeile, flaecheZeileText } from "./privatanteil-flaeche.ts";

const qm = (n: number): Millis => Math.round(n * 1000);
const flaeche = (business: number, total: number) => ({ kind: "area" as const, business: qm(business), total: qm(total) });

describe("flaechenSatz (#2721)", () => {
  it("rundet den betrieblichen Anteil auf zwei Stellen auf, privat ist der Rest", () => {
    // 14,77 von 80,42 qm = 18,366078 %
    expect(flaechenSatz(flaeche(14.77, 80.42))).toEqual({ betrieblich: 1837, privat: 81.63 });
    // 20 von 150 qm = 13,3333 %: kaufmännisch wären es 13,33
    expect(flaechenSatz(flaeche(20, 150))).toEqual({ betrieblich: 1334, privat: 86.66 });
  });

  it("lässt einen glatten Anteil, wie er ist", () => {
    expect(flaechenSatz(flaeche(20, 80))).toEqual({ betrieblich: 2500, privat: 75 });
    expect(flaechenSatz(flaeche(1, 3.2))).toEqual({ betrieblich: 3125, privat: 68.75 });
  });

  it("rundet auch knapp über einem Hundertstel auf", () => {
    // 1 von 99,999 qm = 1,00001 %
    expect(flaechenSatz(flaeche(1, 99.999))).toEqual({ betrieblich: 101, privat: 98.99 });
  });
});

describe("flaechenTeile (#2812, #3035)", () => {
  it("teilt eine Position an ihrer Fläche und lässt den betrieblichen Rest", () => {
    const [teile] = flaechenTeile([{ betrag: { net: 100_000, tax: 19_000 }, allocation: flaeche(14.77, 80.42) }]);
    // 81,63 % von 1.190,00 € brutto sind 971,40 € privat, davon 155,10 € Steuer
    expect(teile).toEqual({ business: { net: 18_370, tax: 3_490 }, private: { net: 81_630, tax: 15_510 } });
  });

  it("rundet mehrere Positionen desselben Satzes einmal aus der Summe", () => {
    // 13 Mieten à 77,00 € brutto zu 19 %, 15 von 80 qm betrieblich (81,25 % privat): je Position gerundet
    // 813,28 €, über die Summe 813,31 €
    const zeilen = Array.from({ length: 13 }, () => 7_700).map((brutto) => {
      const net = roundHalfAwayFromZero((brutto * 10_000) / 11_900);
      return { betrag: { net, tax: brutto - net }, allocation: flaeche(15, 80) };
    });
    const teile = flaechenTeile(zeilen);
    expect(teile.reduce((s, t) => s + t.private.net + t.private.tax, 0)).toBe(81_331);
    // Keine Position mehr als einen Cent daneben, und je Position ergibt betrieblich + privat die eingegebene Zeile
    zeilen.forEach((zeile, i) => {
      const brutto = zeile.betrag.net + zeile.betrag.tax;
      expect(Math.abs(teile[i]!.private.net + teile[i]!.private.tax - (brutto * 8_125) / 10_000)).toBeLessThanOrEqual(1);
      expect(teile[i]!.business.net + teile[i]!.private.net).toBe(zeile.betrag.net);
      expect(teile[i]!.business.tax + teile[i]!.private.tax).toBe(zeile.betrag.tax);
    });
  });

  it("ergibt eine Gruppe, die flaecheIssues annimmt (#3046)", () => {
    // Zwei Mietpositionen zu 19 % mit 10,01 € und 10,22 € brutto, 15 von 80 qm betrieblich (81,25 % privat). Brutto und
    // Steuer verteilt die Gruppe getrennt nach größtem Rest: Position 2 bekommt 8,31 € Brutto und 1,32 € Steuer, also
    // 6,99 € privat netto. Genau wären es 8,59 € × 81,25 % = 6,979375 €, 1,0625 Cent daneben.
    const zu19 = (brutto: number) => {
      const net = roundHalfAwayFromZero((brutto * 10_000) / 11_900);
      return { net, tax: brutto - net };
    };
    const zeilen = [zu19(1_001), zu19(1_022)].map((betrag) => ({ betrag, allocation: flaeche(15, 80) }));
    const teile = flaechenTeile(zeilen);
    expect(teile.map((t) => t.private)).toEqual([
      { net: 683, tax: 130 },
      { net: 699, tax: 132 },
    ]);
    // Wie der Dauerbeleg sie speichert: betriebliche Position und die Entnahme darunter
    const positionen = zeilen.flatMap((zeile, i) => [
      { category: "miete", taxRate: 1900, net: teile[i]!.business.net, tax: teile[i]!.business.tax, originalNet: null, parentId: null, allocation: null },
      {
        category: "privatentnahme",
        taxRate: 1900,
        net: teile[i]!.private.net,
        tax: teile[i]!.private.tax,
        originalNet: null,
        parentId: 2 * i + 1,
        allocation: zeile.allocation,
      },
    ]);
    expect(flaecheIssues(positionen)).toEqual([]);
  });
});

describe("flaechenRechnung (#2721)", () => {
  it("schreibt die Rundung aus", () => {
    expect(flaechenRechnung(flaeche(14.77, 80.42))).toBe("= 18,3661 % betrieblich, aufgerundet auf 18,37 %, privat 81,63 %");
  });

  it("ohne Rundung ohne „aufgerundet“", () => {
    expect(flaechenRechnung(flaeche(20, 80))).toBe("= 25 % betrieblich, privat 75 %");
  });

  it("zeigt so viele Stellen, dass die Aufrundung sichtbar ist", () => {
    // 1 von 99,999 qm = 1,000010 %: Mit vier Stellen stünde „1 %“ neben „aufgerundet auf 1,01 %“
    expect(flaechenRechnung(flaeche(1, 99.999))).toBe("= 1,00001 % betrieblich, aufgerundet auf 1,01 %, privat 98,99 %");
  });
});

describe("allocationSchema (#2721)", () => {
  it("nimmt eine Fläche in Tausendstel", () => {
    expect(allocationSchema.parse({ kind: "area", business: 14_770, total: 80_420 })).toEqual({ kind: "area", business: 14_770, total: 80_420 });
  });

  it.each([
    ["eine andere Art", { kind: "distance", business: 1, total: 2 }],
    ["Gleitkomma", { kind: "area", business: 14.77, total: 80.42 }],
    ["betrieblich 0", { kind: "area", business: 0, total: 80_420 }],
    ["betrieblich so groß wie die ganze Fläche", { kind: "area", business: 80_420, total: 80_420 }],
    ["betrieblich größer", { kind: "area", business: 90_000, total: 80_420 }],
    ["ganz betrieblich nach dem Aufrunden", { kind: "area", business: 99_999, total: 100_000 }],
  ])("lehnt %s ab", (_name, wert) => {
    expect(allocationSchema.safeParse(wert).success).toBe(false);
  });
});

describe("flaecheMoeglich (#2721, #2853)", () => {
  it("bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer", () => {
    expect(flaecheMoeglich("miete")).toBe(true);
    expect(flaecheMoeglich("arbeitszimmer")).toBe(true);
    expect(flaecheMoeglich("telefon")).toBe(false);
    expect(flaecheMoeglich(null)).toBe(false);
  });
});

describe("flaecheIssues (#2721)", () => {
  const miete = { category: "miete", taxRate: 0, net: 21_125, originalNet: null, parentId: null, allocation: null };
  // 1.150,00 € zu 81,63 % privat: 938,75 €
  const entnahme = { category: "privatentnahme", taxRate: 0, net: 93_875, originalNet: null, parentId: 1, allocation: flaeche(14.77, 80.42) };

  it("nimmt eine Entnahme, deren Betrag zur Fläche passt", () => {
    expect(flaecheIssues([miete, entnahme])).toEqual([]);
  });

  it("toleriert die zwei Cent, die die getrennte Rundung von Brutto und Steuer verschieben kann", () => {
    // 81,63 % von 1.150,00 € netto sind 938,745 €
    expect(
      flaecheIssues([
        { ...miete, net: 21_126 },
        { ...entnahme, net: 93_874 },
      ]),
    ).toEqual([]);
    expect(
      flaecheIssues([
        { ...miete, net: 21_123 },
        { ...entnahme, net: 93_877 },
      ]),
    ).toEqual(["Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 81,63 % privat"]);
  });

  it("lehnt einen Betrag ab, der nicht zur Fläche passt", () => {
    expect(
      flaecheIssues([
        { ...miete, net: 21_025 },
        { ...entnahme, net: 93_975 },
      ]),
    ).toEqual(["Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 81,63 % privat"]);
  });

  it("rechnet in Fremdwährung mit dem Netto laut Beleg", () => {
    const fremd = [
      { ...miete, net: 0, originalNet: 21_125 },
      { ...entnahme, net: 0, originalNet: 93_875 },
    ];
    expect(flaecheIssues(fremd)).toEqual([]);
    // Ohne Kurs ist das Euro-Netto 0; die Prüfung muss trotzdem das Netto laut Beleg nehmen
    expect(
      flaecheIssues([
        { ...miete, net: 0, originalNet: 31_125 },
        { ...entnahme, net: 0, originalNet: 83_875 },
      ]),
    ).toEqual(["Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 81,63 % privat"]);
  });

  it("prüft in Euro auch die Steuer der Entnahme", () => {
    // 1.000,00 € netto zu 19 %, 40 von 80 qm: 50 % privat, 95,00 € Steuer an der Entnahme
    const halb = flaeche(40, 80);
    const zeilen = (steuerMiete: number, steuerEntnahme: number) => [
      { ...miete, taxRate: 1900, net: 50_000, tax: steuerMiete },
      { ...entnahme, taxRate: 1900, net: 50_000, tax: steuerEntnahme, allocation: halb },
    ];
    expect(flaecheIssues(zeilen(9_500, 9_500))).toEqual([]);
    // Verteilt der Server die Steuer eines Satzes über mehrere Positionen, darf sie zwei Cent wandern
    expect(flaecheIssues(zeilen(9_502, 9_498))).toEqual([]);
    expect(flaecheIssues(zeilen(9_503, 9_497))).toEqual(["Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 50 % privat"]);
    // Volle Vorsteuer bei halb privater Fläche
    expect(flaecheIssues(zeilen(19_000, 0))).toEqual(["Position 2: Der Privatanteil passt nicht zur Fläche, laut Fläche sind 50 % privat"]);
  });

  it("nur an einem Privatanteil mit Verweis", () => {
    expect(flaecheIssues([{ ...miete, allocation: flaeche(14.77, 80.42) }])).toEqual(["Position 1: Eine Fläche gibt es nur an einem Privatanteil"]);
    expect(flaecheIssues([{ ...entnahme, parentId: null }])).toEqual(["Position 1: Eine Fläche gibt es nur an einem Privatanteil"]);
  });

  it("nennt die Kategorie, bei der es keinen Anteil nach Fläche gibt (#2853)", () => {
    expect(flaecheIssues([{ ...miete, category: "telefon" }, entnahme])).toEqual([
      "Position 2: Für Telefon gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer",
    ]);
  });

  it("bleibt ohne Kategorie lesbar (#2853)", () => {
    // Der Serverpfad (positionen.ts) macht aus null ein "", bevor flaecheIssues prueft
    expect(flaecheIssues([{ ...miete, category: null }, entnahme])).toEqual([
      "Position 2: Für diese Kategorie gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer",
    ]);
    expect(flaecheZeileText("")).toBe(
      "Für diese Kategorie gibt es keinen Privatanteil nach Fläche; möglich ist er nur bei Miete für Geschäftsräume und beim häuslichen Arbeitszimmer",
    );
  });

  it("auch unter dem Arbeitszimmer, wie unter der Miete (#2853)", () => {
    expect(flaecheIssues([{ ...miete, category: "arbeitszimmer" }, entnahme])).toEqual([]);
  });
});
