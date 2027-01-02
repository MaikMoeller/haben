import { describe, expect, it, vi } from "vitest";
import type { LegacySource } from "../../db/schema.ts";

vi.mock("../../db/index.ts", () => ({ db: {}, schema: {} }));
const { takeoverPositions } = await import("./legacy-open-positionen.ts");
const { nonDeductible } = await import("./sevdesk-kategorie.ts");

type Row = { categoryId: string; name: string; rate: number; net: number; tax: number };

/** Kategorie je Position aus der genauesten Angabe der Quelle (#3629), alle Beträge erfunden */
const positions = (source: LegacySource, rows: Row[], raw: object = {}, taxes: { rate: number; net: number; tax: number }[] = [sumOf(rows)]) => {
  const { positions, problem } = takeoverPositions({ source, raw: raw as Record<string, unknown>, taxes, positions: rows }, new Map());
  return { problem, lines: positions.map((p) => [p.category, p.taxRate, p.net, p.tax]) };
};
const sumOf = (rows: Row[]) => ({ rate: 1900, net: rows.reduce((s, r) => s + r.net, 0), tax: rows.reduce((s, r) => s + r.tax, 0) });
const row = (categoryId: string, name = "", net = 10_000, tax = 1_900, rate = 1900): Row => ({ categoryId, name, rate, net, tax });

describe("Kategorie aus der genauesten Angabe", () => {
  it.each([
    ["papierkram-export", "Bewirtungskosten", "", "bewirtung"],
    ["papierkram-export", "Zeitschriften, Bücher", "", "literatur"],
    // Aus den Bezeichnungen geraten kämen „sonstiges“ und „porto“ heraus
    ["accountable", "miete", "Miete für Geschäftsräume", "miete"],
    ["accountable", "bezugsnebenkosten", "Bezugsnebenkosten (Fracht und Versand beim Wareneinkauf)", "bezugsnebenkosten"],
    ["import", "kfzReparatur", "Werkstatt", "kfzReparatur"],
    // Kein Schlüssel oder keiner für Aufwand: weiter nach dem Namen
    ["import", "4711", "Bewirtung", "bewirtung"],
    ["import", "toString", "Bewirtung", "bewirtung"],
    ["import", "privatentnahme", "Privat", "sonstiges"],
    // Andere Quellen nennen keine Schlüssel von Haben
    ["moco", "miete", "Porto", "porto"],
    ["lexoffice", "a1", "Übernachtungskosten", "uebernachtung"],
    ["lexoffice", "a1", "Geschenke über 50 €", "geschenkeNichtAbziehbar"],
  ] as const)("%s: „%s“, „%s“ ist %s", (source, categoryId, name, category) => {
    expect(positions(source, [row(categoryId, name)])).toEqual({ problem: null, lines: [[category, 1900, 10_000, 1_900]] });
  });

  it.each([
    ["papierkram-export", row("Bürobedarf, Bewirtungskosten"), {}],
    ["papierkram-export", row("Bewirtungskosten, Unbekanntes"), {}],
    ["fastbill", row("Büromaterial", "Büromaterial"), { CATEGORY: ["Büromaterial", "Bewirtung"] }],
  ] as const)("%s: mehrere Kategorien ohne Betrag je Kategorie fallen auf", (source, line, raw) => {
    expect(positions(source, [line], raw).problem).toBe("unsplit");
  });

  it("FastBill mit einer Kategorie in der Liste bleibt übernehmbar", () => {
    expect(positions("fastbill", [row("Porto", "Porto")], { CATEGORY: ["Porto"] })).toEqual({ problem: null, lines: [["porto", 1900, 10_000, 1_900]] });
  });
});

describe("Einfuhrumsatzsteuer aus Lexware Office (#4621)", () => {
  const einfuhr = row("e", "Einfuhrumsatzsteuer", 20_000, 0, 0);
  const nullSatz = (net: number) => [{ rate: 0, net, tax: 0 }];

  it("zu 0 % ist es die Kategorie des Bescheids, auch mit Zusatz im Namen", () => {
    const erwartet = { problem: null, lines: [["einfuhrumsatzsteuer", 0, 20_000, 0]] };
    expect(positions("lexoffice", [einfuhr], {}, nullSatz(20_000))).toEqual(erwartet);
    expect(positions("lexoffice", [{ ...einfuhr, name: "Einfuhrumsatzsteuer (EUSt)" }], {}, nullSatz(20_000))).toEqual(erwartet);
  });

  it("mit Steuer darauf oder aus einem anderen Programm bleibt es „Sonstiges“", () => {
    expect(positions("lexoffice", [row("e", "Einfuhrumsatzsteuer")]).lines).toEqual([["sonstiges", 1900, 10_000, 1_900]]);
    expect(positions("papierkram", [einfuhr], {}, nullSatz(20_000)).lines).toEqual([["sonstiges", 0, 20_000, 0]]);
  });

  it("mit Steuer darauf neben einer anderen Kategorie oder laut Beleg bleibt es „Sonstiges“", () => {
    expect(positions("lexoffice", [row("e", "Einfuhrumsatzsteuer"), row("p", "Porto", 1_000, 190)])).toEqual({
      problem: null,
      lines: [
        ["sonstiges", 1900, 10_000, 1_900],
        ["porto", 1900, 1_000, 190],
      ],
    });
    expect(positions("lexoffice", [einfuhr], {}, [{ rate: 1900, net: 20_000, tax: 3_800 }]).lines).toEqual([["sonstiges", 1900, 20_000, 3_800]]);
  });

  it("passen die Kategorien nicht zu den Beträgen, gilt sie nicht für den ganzen Beleg", () => {
    const { problem, lines } = positions("lexoffice", [einfuhr, row("p", "Porto", 1_000, 0, 0)], {}, nullSatz(25_000));
    expect(problem).toBe("amounts");
    expect(lines).toEqual([["sonstiges", 0, 25_000, 0]]);
  });
});

describe("Steuer und Rundung je Position", () => {
  const buero = row("a", "Bürobedarf", 1_000, 190);
  const geschenk = row("b", "Geschenke nicht abzugsfähig", 103, 20);

  it("lässt die ausgewiesene Steuer an ihrer Position, wenn sie zusammen die des Satzes ergibt", () => {
    expect(positions("lexoffice", [buero, geschenk, geschenk])).toEqual({
      problem: null,
      lines: [
        ["buero", 1900, 1_000, 190],
        ["geschenkeNichtAbziehbar", 1900, 206, 40],
      ],
    });
  });

  it("sevDesk legt den Rundungsrest aller Sätze auf den größten, andere Quellen runden je Satz", () => {
    const rows = [row("a", "Bürobedarf", 10_000, 1_900), ...Array.from({ length: 6 }, () => row("b", "Fachliteratur", 100, 7, 700))];
    const taxes = [
      { rate: 1900, net: 10_002, tax: 1_900 },
      { rate: 700, net: 600, tax: 42 },
    ];
    expect(positions("sevdesk", rows, {}, taxes)).toEqual({
      problem: null,
      lines: [
        ["buero", 1900, 10_002, 1_900],
        ["literatur", 700, 600, 42],
      ],
    });
    expect(positions("lexoffice", rows, {}, taxes).problem).toBe("amounts");
  });

  it("verteilt sie nach Netto, wenn sie abweicht", () => {
    // 2,09 € auf 10,00 € und 1,03 €: 1,8948 € und 0,1952 €
    expect(positions("lexoffice", [buero, geschenk], {}, [{ rate: 1900, net: 1_103, tax: 209 }])).toEqual({
      problem: null,
      lines: [
        ["buero", 1900, 1_000, 189],
        ["geschenkeNichtAbziehbar", 1900, 103, 20],
      ],
    });
  });

  it("zählt für die Rundung nur Positionen desselben Satzes", () => {
    const siebenProzent = Array.from({ length: 20 }, () => row("c", "Fachbücher", 100, 7, 700));
    const taxes = (net: number) => [
      { rate: 1900, net, tax: 190 },
      { rate: 700, net: 2_000, tax: 140 },
    ];
    expect(positions("lexoffice", [buero, ...siebenProzent], {}, taxes(1_001)).problem).toBeNull();
    expect(positions("lexoffice", [buero, ...siebenProzent], {}, taxes(1_020)).problem).toBe("amounts");
  });
});

describe("Anteil der nicht abzugsfähigen Bewirtung", () => {
  const stand = (abziehbar: number, nicht: number, trinkgeld = 0) => {
    const accounts = { "4650": abziehbar, "4654": nicht };
    const raw = {
      positions: Object.keys(accounts).map((number03) => ({ accountDatev: { id: number03, number03, number: number03 === "4650" ? "6640" : "6644" } })),
    };
    return nonDeductible(
      {
        source: "sevdesk",
        direction: "ausgabe",
        raw,
        positions: [...Object.entries(accounts).map(([id, net]) => row(id, "", net, 0)), ...(trinkgeld ? [row("4650", "", trinkgeld, 0, 0)] : [])],
      },
      new Map(),
    );
  };

  it.each([
    [7_000, 3_000, null],
    [778, 334, null],
    [-7_000, -3_000, null],
    [8_000, 2_000, null],
    [4_000, 6_000, "anteil"],
    [-4_000, -6_000, "anteil"],
    [6_900, 3_100, "anteil"],
  ])("%i neben %i: %s", (abziehbar, nicht, erwartet) => {
    expect(stand(abziehbar, nicht)).toBe(erwartet);
  });

  it("sperrt nicht, wenn sich die Positionen auf dem Konto der nicht abziehbaren aufheben", () => {
    const raw = {
      positions: [
        ["4980", "6850"],
        ["4654", "6644"],
        ["4654", "6644"],
      ].map(([number03, number]) => ({ accountDatev: { id: number03, number03, number } })),
    };
    const mit = (letzte: Row) =>
      nonDeductible({ source: "sevdesk", direction: "ausgabe", raw, positions: [row("4980"), row("4654", "", 3_000, 570), letzte] }, new Map());
    expect(mit(row("4654", "", -3_000, -570))).toBeNull();
    expect(mit(row("4654", "", -2_000, -380))).toBe("ganz");
    // Je Satz: 19 % und 7 % heben sich nicht auf
    expect(mit(row("4654", "", -3_000, -570, 700))).toBe("ganz");
  });

  it("zählt das Trinkgeld nicht mit, sevDesk hat es auf keines der Konten gebucht", () => {
    expect(stand(6_500, 3_500, 2_000)).toBe("anteil");
    expect(stand(7_000, 3_000, 2_000)).toBeNull();
    // auch nicht als weiterer Cent Spielraum
    expect(stand(6_997, 3_003, 500)).toBe("anteil");
  });
});
