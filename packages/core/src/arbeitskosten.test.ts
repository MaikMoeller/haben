import { describe, expect, it } from "vitest";
import {
  arbeitsanteilColumns,
  arbeitsanteilProblem,
  arbeitsanteilSchema,
  arbeitskostenAnteil,
  arbeitskostenAnteilGesamt,
  arbeitskostenFelder,
  arbeitskostenImBeleg,
  arbeitskostenJeSatz,
  arbeitskostenTeil,
  type ArbeitskostenLine,
} from "./arbeitskosten.ts";
import { computeInvoice } from "./invoice.ts";

// Beispiel aus #712: 3 Rauchwarnmelder je 31,00 € (Material), Montage 3 × 8,00 €, Anfahrt 35,00 € → Arbeit und Fahrt 59,00 €
const melder = (taxRate: 0 | 1900, brutto = false): ArbeitskostenLine[] => {
  const preis = (cents: number) => (brutto && taxRate === 1900 ? Math.round(cents * 1.19) : cents);
  return [
    { quantity: 3000, unitPrice: preis(3100), taxRate },
    { quantity: 3000, unitPrice: preis(800), taxRate, arbeitskosten: true },
    { quantity: 1000, unitPrice: preis(3500), taxRate, arbeitskosten: true },
  ];
};

describe("arbeitskostenAnteil (§ 35a EStG)", () => {
  it("ohne gekennzeichnete Position kein Anteil", () => {
    expect(arbeitskostenAnteil([{ quantity: 1000, unitPrice: 5000, taxRate: 1900 }], "netto")).toBeNull();
    expect(arbeitskostenAnteil([], "netto")).toBeNull();
  });

  it("Kleinunternehmer: Summe der Positionen für Arbeit und Fahrt", () => {
    expect(arbeitskostenAnteil(melder(0), "netto")).toBe(5900);
  });

  it("Nettopreise: brutto mit der Steuer des Satzes, Bruttopreise wie eingegeben", () => {
    expect(arbeitskostenAnteil(melder(1900), "netto")).toBe(5900 + 1121);
    // 8,00 € netto = 9,52 € brutto, 35,00 € = 41,65 €: 3 × 9,52 + 41,65
    expect(arbeitskostenAnteil(melder(1900, true), "brutto")).toBe(3 * 952 + 4165);
  });

  it("Positionsrabatt und Gesamtrabatt mindern den Anteil wie die Summe", () => {
    const lines = melder(0).map((l) => (l.arbeitskosten ? { ...l, discount: { kind: "prozent" as const, value: 1000 } } : l));
    expect(arbeitskostenAnteil(lines, "netto")).toBe(5310);
    // 10 % Gesamtrabatt auf 152,00 €: der Anteil sinkt im selben Verhältnis
    expect(arbeitskostenAnteil(melder(0), "netto", { kind: "prozent", value: 1000 })).toBe(5310);
    // Fester Rabatt 15,20 € von 152,00 €, also 10 %
    expect(arbeitskostenAnteil(melder(0), "netto", { kind: "betrag", value: 1520 })).toBe(5310);
    // Gesamtrabatt in Höhe der Summe ergibt 0
    const total = computeInvoice(melder(0)).totals.gross;
    expect(arbeitskostenAnteil(melder(0), "netto", { kind: "betrag", value: total })).toBe(0);
  });

  it("je Steuersatz getrennt; Abzugspositionen der Schlussrechnung zählen nicht", () => {
    const lines: ArbeitskostenLine[] = [
      { quantity: 1000, unitPrice: 10_000, taxRate: 1900, arbeitskosten: true },
      { quantity: 1000, unitPrice: 5000, taxRate: 700, arbeitskosten: true },
      { quantity: 1000, unitPrice: -2000, taxRate: 1900, arbeitskosten: true, deductionOf: "abschlag" },
    ];
    expect(arbeitskostenAnteil(lines, "netto")).toBe(11_900 + 5350);
  });

  it("Storno: negierte Positionen ergeben den negierten Anteil", () => {
    const storno = melder(1900).map((l) => ({ ...l, unitPrice: -l.unitPrice }));
    expect(arbeitskostenAnteil(storno, "netto")).toBe(-(5900 + 1121));
  });

  it("Rechnung mit Korrekturen: die Steuer kommt einmal auf den Rest je Satz, nicht je Beleg gerundet (#3861)", () => {
    const beleg = (unitPrice: number, priceMode: "netto" | "brutto" = "netto") => ({
      lines: [{ quantity: 1000, unitPrice, taxRate: 1900, arbeitskosten: true }],
      priceMode,
    });
    // 1.250,50 − 98,75 = 1.151,75 €, dazu 19 % = 218,83 €; einzeln gerundet wären es 237,60 − 18,76 = 218,84 €
    expect(arbeitskostenAnteilGesamt([beleg(125_050), beleg(-9_875)])).toBe(137_058);
    expect(arbeitskostenAnteilGesamt([beleg(119_000, "brutto"), beleg(-23_800, "brutto")])).toBe(95_200);
    expect(arbeitskostenAnteilGesamt([{ lines: [{ quantity: 1000, unitPrice: 5000, taxRate: 1900 }], priceMode: "netto" }])).toBeNull();
  });
});

describe("Anteil je Steuersatz und Teil eines Abschlags (#1667)", () => {
  // Zu 19 %: Fliesen 4.000 € und Verlegen 6.000 € (Arbeit); zu 7 %: Material 1.000 € und Arbeit 1.000 €
  const auftrag: ArbeitskostenLine[] = [
    { quantity: 1000, unitPrice: 400_000, taxRate: 1900 },
    { quantity: 1000, unitPrice: 600_000, taxRate: 1900, arbeitskosten: true },
    { quantity: 1000, unitPrice: 100_000, taxRate: 700 },
    { quantity: 1000, unitPrice: 100_000, taxRate: 700, arbeitskosten: true },
  ];

  it("je Satz Anteil und Summe nach Gesamtrabatt, im Preismodus der Positionen", () => {
    expect(arbeitskostenJeSatz(auftrag)).toEqual(
      new Map([
        [1900, { anteil: 600_000, summe: 1_000_000 }],
        [700, { anteil: 100_000, summe: 200_000 }],
      ]),
    );
    expect(arbeitskostenJeSatz(auftrag, { kind: "prozent", value: 1000 })).toEqual(
      new Map([
        [1900, { anteil: 540_000, summe: 900_000 }],
        [700, { anteil: 90_000, summe: 180_000 }],
      ]),
    );
  });

  it("Satz ohne gekennzeichnete Position mit Anteil 0", () => {
    expect(arbeitskostenJeSatz([{ quantity: 1000, unitPrice: 5000, taxRate: 700 }]).get(700)).toEqual({ anteil: 0, summe: 5000 });
  });

  it("Teil eines Abschlags im Verhältnis des Satzes, kaufmännisch gerundet", () => {
    expect(arbeitskostenTeil(270_000, { anteil: 540_000, summe: 900_000 })).toBe(162_000);
    // 1.000,01 € × 1 / 3 = 333,336… → 333,34 €
    expect(arbeitskostenTeil(100_001, { anteil: 1, summe: 3 })).toBe(33_334);
    expect(arbeitskostenTeil(-270_000, { anteil: 540_000, summe: 900_000 })).toBe(-162_000);
  });

  it("ganz Arbeit, ganz Material oder ohne Summe", () => {
    expect(arbeitskostenTeil(12_345, { anteil: 500, summe: 500 })).toBe(12_345);
    expect(arbeitskostenTeil(12_345, { anteil: 0, summe: 500 })).toBe(0);
    expect(arbeitskostenTeil(12_345, { anteil: 0, summe: 0 })).toBe(0);
  });
});

describe("Teil einer Position (#3620)", () => {
  const prozent = (value: number) => ({ kind: "prozent" as const, value });
  const betrag = (value: number) => ({ kind: "betrag" as const, value });
  // 3 Rauchwarnmelder mit Montage je 40,00 €, davon 60 % bzw. 24,00 € je Stück Arbeit
  const melderMitMontage: ArbeitskostenLine = { quantity: 3000, unitPrice: 4000, taxRate: 0, arbeitskosten: true };

  it("zählt nur den Anteil in Prozent oder als Betrag je Einheit, ohne Anteil die ganze Position", () => {
    expect(arbeitskostenAnteil([melderMitMontage], "netto")).toBe(12_000);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil: null }], "netto")).toBe(12_000);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil: prozent(6000) }], "netto")).toBe(7200);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil: betrag(2400) }], "netto")).toBe(7200);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil: prozent(10_000) }], "netto")).toBe(12_000);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil: betrag(4000) }], "netto")).toBe(12_000);
  });

  it("zählt mit ganz gekennzeichneten Positionen zusammen und lässt Material draußen", () => {
    const lines: ArbeitskostenLine[] = [
      { ...melderMitMontage, arbeitsanteil: betrag(2400) },
      { quantity: 1000, unitPrice: 3500, taxRate: 0, arbeitskosten: true },
      { quantity: 1000, unitPrice: 900, taxRate: 0 },
    ];
    expect(arbeitskostenAnteil(lines, "netto")).toBe(7200 + 3500);
  });

  it("rechnet die Steuer bei Nettopreisen dazu; bei Bruttopreisen ist der Betrag brutto", () => {
    const line = { ...melderMitMontage, taxRate: 1900, arbeitsanteil: betrag(2400) };
    expect(arbeitskostenAnteil([line], "netto")).toBe(8568);
    expect(arbeitskostenAnteil([line], "brutto")).toBe(7200);
  });

  it("mindert den Anteil mit Positionsrabatt und Gesamtrabatt im selben Verhältnis wie die Position", () => {
    for (const arbeitsanteil of [prozent(6000), betrag(2400)]) {
      expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil, discount: prozent(1000) }], "netto")).toBe(6480);
      // 30,00 € auf 120,00 € sind ein Viertel
      expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil, discount: betrag(3000) }], "netto")).toBe(5400);
      expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil }], "netto", prozent(1000))).toBe(6480);
      expect(arbeitskostenAnteil([{ ...melderMitMontage, arbeitsanteil, discount: prozent(1000) }], "netto", prozent(1000))).toBe(5832);
    }
  });

  it("rundet kaufmännisch und kommt mit Bruchteilen der Menge zurecht", () => {
    // 33,33 € × 50 % = 16,665 €
    expect(arbeitskostenAnteil([{ quantity: 1000, unitPrice: 3333, taxRate: 0, arbeitskosten: true, arbeitsanteil: prozent(5000) }], "netto")).toBe(1667);
    expect(arbeitskostenAnteil([{ quantity: 1500, unitPrice: 4000, taxRate: 0, arbeitskosten: true, arbeitsanteil: betrag(2400) }], "netto")).toBe(3600);
  });

  it("folgt bei Storno dem Vorzeichen der Position; der gespeicherte Betrag bleibt positiv", () => {
    for (const arbeitsanteil of [prozent(6000), betrag(2400)]) {
      const line = { ...melderMitMontage, taxRate: 1900, arbeitsanteil };
      const summe = arbeitskostenAnteil([line], "netto")!;
      expect(arbeitskostenAnteil([{ ...line, unitPrice: -4000 }], "netto")).toBe(-summe);
    }
  });

  it("ergibt ohne Einzelpreis keinen Anteil statt eines Rechenfehlers", () => {
    expect(arbeitskostenAnteil([{ ...melderMitMontage, unitPrice: 0, arbeitsanteil: betrag(2400) }], "netto")).toBe(0);
    expect(arbeitskostenAnteil([{ ...melderMitMontage, unitPrice: 0, arbeitsanteil: prozent(6000) }], "netto")).toBe(0);
  });

  it("gibt den Anteil je Steuersatz an den Zahlungsplan weiter", () => {
    const anteile = arbeitskostenJeSatz([{ ...melderMitMontage, arbeitsanteil: betrag(2400) }]);
    expect(anteile.get(0)).toEqual({ anteil: 7200, summe: 12_000 });
    expect(arbeitskostenTeil(5000, anteile.get(0)!)).toBe(3000);
  });

  it("lehnt einen Anteil ohne Kennzeichen und einen Betrag über dem Einzelpreis ab", () => {
    const line = { unitPrice: 4000, arbeitskosten: true };
    expect(arbeitsanteilProblem(line)).toBeNull();
    expect(arbeitsanteilProblem({ ...line, arbeitsanteil: betrag(4000) })).toBeNull();
    expect(arbeitsanteilProblem({ ...line, arbeitsanteil: betrag(4001) })).toBe("Der Arbeitsanteil ist höher als der Einzelpreis");
    expect(arbeitsanteilProblem({ ...line, unitPrice: -4000, arbeitsanteil: betrag(4000) })).toBeNull();
    expect(arbeitsanteilProblem({ ...line, unitPrice: 0, arbeitsanteil: betrag(1) })).toBe("Der Arbeitsanteil ist höher als der Einzelpreis");
    expect(arbeitsanteilProblem({ ...line, arbeitsanteil: prozent(10_000) })).toBeNull();
    expect(arbeitsanteilProblem({ unitPrice: 4000, arbeitskosten: false, arbeitsanteil: null })).toBeNull();
    for (const arbeitskosten of [false, undefined]) {
      expect(arbeitsanteilProblem({ unitPrice: 4000, arbeitskosten, arbeitsanteil: prozent(6000) })).toBe(
        "Ein Arbeitsanteil braucht das Kennzeichen für Arbeit, Maschinen und Fahrt",
      );
    }
  });

  it("nimmt Prozent bis 100 und positive Beträge an", () => {
    for (const gueltig of [prozent(1), prozent(10_000), betrag(1)]) expect(arbeitsanteilSchema.safeParse(gueltig).success).toBe(true);
    for (const falsch of [prozent(0), prozent(10_001), prozent(50.5), betrag(0), betrag(-2400), betrag(1.5), { kind: "anteil", value: 1 }]) {
      expect(arbeitsanteilSchema.safeParse(falsch).success).toBe(false);
    }
  });

  it("übersetzt zwischen Spalten, Eingabe und Beleg; im Beleg fehlt, was nicht gesetzt ist", () => {
    expect(arbeitsanteilColumns(prozent(6000))).toEqual({ arbeitsanteilProzent: 6000, arbeitsanteilBetrag: null });
    expect(arbeitsanteilColumns(betrag(2400))).toEqual({ arbeitsanteilProzent: null, arbeitsanteilBetrag: 2400 });
    expect(arbeitsanteilColumns(undefined)).toEqual({ arbeitsanteilProzent: null, arbeitsanteilBetrag: null });
    for (const arbeitsanteil of [prozent(6000), betrag(2400), null]) {
      const felder = arbeitskostenFelder({ arbeitskosten: true, ...arbeitsanteilColumns(arbeitsanteil) });
      expect(felder).toEqual({ arbeitskosten: true, arbeitsanteil });
      expect(arbeitskostenImBeleg(felder)).toEqual({ arbeitskosten: true, ...(arbeitsanteil ? { arbeitsanteil } : {}) });
    }
    expect(arbeitskostenImBeleg({ arbeitskosten: false, arbeitsanteil: null })).toEqual({});
    expect(arbeitskostenImBeleg({})).toEqual({});
  });
});
