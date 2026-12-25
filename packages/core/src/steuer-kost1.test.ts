import { describe, expect, it } from "vitest";
import { ACCOUNTS } from "./kontenplan.ts";
import { istSteuerkonto } from "./steuerkonten.ts";
import { folgeKost1, kost1Zuwachs, nachKost1, steuerzeilen, summeJeKost1, type Kost1Betrag } from "./steuer-kost1.ts";

const summe = (teile: readonly Kost1Betrag[]) => teile.reduce((s, t) => s + t.betrag, 0);

describe("nachKost1", () => {
  it("teilt nach Gewicht, die Summe stimmt exakt", () => {
    const teile = nachKost1(634, [
      { kost1: "A", betrag: 1_111 },
      { kost1: "B", betrag: 2_222 },
    ]);
    expect(teile).toEqual([
      { kost1: "A", betrag: 211 },
      { kost1: "B", betrag: 423 },
    ]);
    expect(summe(teile)).toBe(634);
  });

  it("die Reihenfolge der Gewichte spielt keine Rolle", () => {
    const gewichte = [
      { kost1: "B", betrag: 333 },
      { kost1: "C", betrag: 334 },
      { kost1: "A", betrag: 333 },
    ];
    expect(nachKost1(1, gewichte)).toEqual(nachKost1(1, [...gewichte].reverse()));
    expect(summe(nachKost1(1, gewichte))).toBe(1);
  });

  it("fasst gleiche KOST1 zusammen, null ist eine eigene Gruppe", () => {
    expect(
      nachKost1(300, [
        { kost1: "A", betrag: 100 },
        { kost1: null, betrag: 100 },
        { kost1: "A", betrag: 100 },
      ]),
    ).toEqual([
      { kost1: "A", betrag: 200 },
      { kost1: null, betrag: 100 },
    ]);
  });

  it("eine Gruppe bekommt alles; ohne Gewichte oder bei Summe 0 bleibt es ohne Kostenstelle", () => {
    expect(nachKost1(190, [{ kost1: "A", betrag: 1_000 }])).toEqual([{ kost1: "A", betrag: 190 }]);
    expect(nachKost1(190, [])).toEqual([{ kost1: null, betrag: 190 }]);
    expect(
      nachKost1(190, [
        { kost1: "A", betrag: 500 },
        { kost1: "B", betrag: -500 },
      ]),
    ).toEqual([{ kost1: null, betrag: 190 }]);
    expect(nachKost1(190, [{ kost1: "A", betrag: 0 }])).toEqual([{ kost1: null, betrag: 190 }]);
  });

  it("Gutschrift: negative Gewichte und negativer Betrag ergeben dieselben Anteile mit umgekehrtem Vorzeichen", () => {
    const gewichte = [
      { kost1: "A", betrag: 6_000 },
      { kost1: "B", betrag: 4_000 },
    ];
    const gutschrift = nachKost1(
      -1_900,
      gewichte.map((g) => ({ ...g, betrag: -g.betrag })),
    );
    expect(gutschrift).toEqual([
      { kost1: "A", betrag: -1_140 },
      { kost1: "B", betrag: -760 },
    ]);
    expect(summe(nachKost1(-7, gewichte))).toBe(-7);
  });
});

describe("kost1Zuwachs", () => {
  const gewichte = [
    { kost1: "A", betrag: 3_333 },
    { kost1: "B", betrag: 3_333 },
    { kost1: "C", betrag: 3_334 },
  ];

  it("aufaddiert über drei Teilzahlungen ergibt es je KOST1 genau nachKost1(gesamt)", () => {
    // Bis zum jeweiligen Stand bezahlte Steuer von insgesamt 1 900: nach der ersten, zweiten und dritten Teilzahlung
    const staende = [0, 400, 1_330, 1_900];
    const summiert = new Map<string | null, number>();
    for (const [i, nachher] of staende.slice(1).entries()) {
      for (const { kost1, betrag } of kost1Zuwachs(gewichte, staende[i]!, nachher)) summiert.set(kost1, (summiert.get(kost1) ?? 0) + betrag);
    }
    const gesamt = new Map(nachKost1(1_900, gewichte).map(({ kost1, betrag }) => [kost1, betrag]));
    expect(summiert).toEqual(gesamt);
    expect([...summiert.values()].reduce((s, b) => s + b, 0)).toBe(1_900);
  });

  it("jeder Zuwachs hat genau die Summe der Zahlung", () => {
    expect(summe(kost1Zuwachs(gewichte, 400, 1_330))).toBe(930);
  });
});

describe("summeJeKost1", () => {
  it("fasst je KOST1 zusammen und gibt einen Rest der Gruppe ohne Kostenstelle", () => {
    expect(
      summeJeKost1(
        [
          { kost1: "A", betrag: 100 },
          { kost1: "A", betrag: 50 },
          { kost1: "B", betrag: 0 },
        ],
        160,
      ),
    ).toEqual([
      { kost1: "A", betrag: 150 },
      { kost1: null, betrag: 10 },
    ]);
  });
});

describe("steuerzeilen", () => {
  const zeile = (betrag: number) => ({ account: "1776", debit: 0, credit: betrag, taxCode: "USt19" as const });

  it("ein Teil bleibt eine Zeile ohne euerGruppierung, KOST1 nur wenn vorhanden", () => {
    expect(steuerzeilen([{ kost1: null, betrag: 190 }], 0, zeile)).toEqual([zeile(190)]);
    expect(steuerzeilen([{ kost1: "A", betrag: 190 }], 0, zeile)).toEqual([{ ...zeile(190), kost1: "A" }]);
  });

  it("mehrere Teile tragen den Index des Satzes und nie KOST2", () => {
    const zeilen = steuerzeilen(
      [
        { kost1: "A", betrag: 114 },
        { kost1: "B", betrag: 0 },
        { kost1: "C", betrag: 76 },
      ],
      1,
      zeile,
    );
    expect(zeilen).toEqual([
      { ...zeile(114), kost1: "A", euerGruppierung: 1 },
      { ...zeile(76), kost1: "C", euerGruppierung: 1 },
    ]);
  });
});

describe("istSteuerkonto", () => {
  it.each(["SKR03", "SKR04"] as const)("%s: alle Steuerkonten, kein Erlös-, Aufwands- oder Personenkonto", (kr) => {
    const a = ACCOUNTS[kr];
    const steuer = [
      ...Object.values(a.ust),
      ...Object.values(a.ustNichtFaellig),
      ...Object.values(a.vorsteuer),
      a.vorsteuerNochNichtAbziehbar,
      a.ustRc,
      a.ustRcNochNichtEntstanden,
      a.vorsteuerRc,
      ...Object.values(a.vorsteuerIge),
      ...Object.values(a.ustIge),
    ];
    for (const konto of steuer) expect(istSteuerkonto(kr, konto), konto).toBe(true);
    for (const konto of [a.erloese[1900], a.forderungen, a.verbindlichkeiten, a.bank, a.skontiGewaehrt, a.privatentnahmen, "4530", "9999"]) {
      expect(istSteuerkonto(kr, konto), konto).toBe(false);
    }
  });

  it("die Nummern in SKR03 und SKR04 gehören nur zu ihrem Rahmen", () => {
    expect([istSteuerkonto("SKR03", "1576"), istSteuerkonto("SKR04", "1576")]).toEqual([true, false]);
    expect([istSteuerkonto("SKR04", "1406"), istSteuerkonto("SKR03", "1406")]).toEqual([true, false]);
  });
});

describe("folgeKost1", () => {
  const anteil = { rate: 1900, base: -200, tax: -38 } as const;
  const entgelt = new Map([
    [
      1900,
      [
        { kost1: "A", betrag: 100 },
        { kost1: "B", betrag: 100 },
      ],
    ],
  ] as const);

  it("teilt die Steuer wie das Entgelt", () => {
    expect(folgeKost1(entgelt, [], [anteil]).get(1900)).toEqual([
      { kost1: "A", base: -100, tax: -19 },
      { kost1: "B", base: -100, tax: -19 },
    ]);
  });

  it("nimmt schon gebuchte Steuer je KOST1 auf den Cent zurück (#3862)", () => {
    const steuer = new Map([
      [
        1900,
        [
          { kost1: "A", betrag: 20 },
          { kost1: "B", betrag: 18 },
        ],
      ],
    ] as const);
    expect(folgeKost1(entgelt, [], [anteil], steuer).get(1900)).toEqual([
      { kost1: "A", base: -100, tax: -20 },
      { kost1: "B", base: -100, tax: -18 },
    ]);
  });
});
