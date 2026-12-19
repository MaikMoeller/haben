import { describe, expect, it } from "vitest";
import {
  alternativeInsertIndex,
  alternativeMain,
  alternativeOutOrder,
  canOfferAsOptional,
  canRemoveQuoteLine,
  followingAlternatives,
  chosenLines,
  choiceProblem,
  continuesQuoteBlock,
  countsInTotal,
  quoteLineKindProblem,
  quoteLineNumbers,
  withoutQuoteLine,
  withQuoteLineKind,
} from "./angebotspositionen.ts";
import { listBlocks, moveBlock } from "./reihenfolge.ts";

const lines = [
  { position: 1, kind: null },
  { position: 2, kind: "alternative" as const },
  { position: 3, kind: "alternative" as const },
  { position: 4, kind: null },
  { position: 5, kind: "optional" as const },
  { position: 6, kind: "optional" as const },
];

describe("Optionale und alternative Positionen", () => {
  it("zählen nicht zur Summe des Angebots", () => {
    expect(lines.filter(countsInTotal).map((l) => l.position)).toEqual([1, 4]);
  });

  it("eine Alternative gehört zur Hauptposition davor", () => {
    expect(alternativeMain(lines, 2)).toBe(1);
    expect(alternativeMain(lines, 3)).toBe(1);
    expect(alternativeMain(lines, 4)).toBeNull();
  });

  it("Alternative braucht eine Hauptposition, mindestens eine Position zählt", () => {
    expect(quoteLineKindProblem(lines)).toBeNull();
    expect(quoteLineKindProblem([{ position: 1, kind: "alternative" }])).toBe("Position 1: Eine Alternative steht unter ihrer Hauptposition");
    expect(
      quoteLineKindProblem([
        { position: 1, kind: null },
        { position: 2, kind: "optional" },
        { position: 3, kind: "alternative" },
      ]),
    ).toBe("Position 3: Eine Alternative steht unter ihrer Hauptposition");
    expect(quoteLineKindProblem([{ position: 1, kind: "optional" }])).toBe("Mindestens eine Position muss zur Angebotssumme zählen");
  });

  it("ohne Auswahl gelten die Hauptpositionen, keine optionale", () => {
    expect(chosenLines(lines, []).map((l) => l.position)).toEqual([1, 4]);
  });

  it("gewählte Alternative ersetzt ihre Hauptposition, optionale kommen dazu", () => {
    expect(chosenLines(lines, [3, 6]).map((l) => l.position)).toEqual([3, 4, 6]);
  });

  it("je Hauptposition höchstens eine Alternative, nur Positionen des Angebots", () => {
    expect(choiceProblem(lines, [2, 3])).toBe("Zu Position 1 ist nur eine Alternative wählbar");
    expect(choiceProblem(lines, [1])).toBe("Position 1 ist weder optional noch Alternative");
    expect(choiceProblem(lines, [9])).toBe("Position 9 gibt es im Angebot nicht");
    expect(choiceProblem(lines, [2, 5, 6])).toBeNull();
  });
});

describe("Verschieben im Angebot (#358)", () => {
  const blocks = (kinds: ("optional" | "alternative" | null)[]) => listBlocks(kinds.length, (i) => continuesQuoteBlock(kinds, i));

  it("Hauptposition und ihre Alternativen bilden einen Block", () => {
    expect(blocks(lines.map((l) => l.kind))).toEqual([
      { start: 0, length: 3 },
      { start: 3, length: 1 },
      { start: 4, length: 1 },
      { start: 5, length: 1 },
    ]);
  });

  // [1] [2] [3]: unter einer optionalen Position hat die Alternative 3 keine Hauptposition (2 ist optional) und wandert
  // nicht mit 2
  it.each([
    ["ohne Hauptposition davor", ["optional", "alternative", null] as const],
    ["unter einer optionalen Position", [null, "optional", "alternative"] as const],
  ])("eine Alternative %s steht für sich", (_, kinds) => {
    expect(blocks([...kinds])).toEqual([
      { start: 0, length: 1 },
      { start: 1, length: 1 },
      { start: 2, length: 1 },
    ]);
  });

  it("nach dem Verschieben gehört jede Alternative noch zu ihrer Hauptposition", () => {
    const verschieben = (list: typeof lines, from: number, to: number) => moveBlock(list, blocks(list.map((l) => l.kind)), from, to);
    // Blöcke [1 2 3] [4] [5] [6]: die optionale Position 5 ganz nach oben, danach der Block der Position 1 ans Ende
    const moved = verschieben(verschieben(lines, 2, 0), 1, 3);
    const renumbered = moved.map((l, i) => ({ ...l, old: l.position, position: i + 1 }));
    expect(renumbered.map((l) => l.old)).toEqual([5, 4, 6, 1, 2, 3]);
    expect(quoteLineKindProblem(renumbered)).toBeNull();
    expect(alternativeMain(renumbered, 5)).toBe(4);
    expect(alternativeMain(renumbered, 6)).toBe(4);
  });
});

describe("Positionseditor im Angebot (#358)", () => {
  const A = "alternative" as const;
  const O = "optional" as const;

  it("Alternativen tragen die Nummer ihrer Hauptposition mit Buchstaben, die übrigen zählen weiter", () => {
    expect(quoteLineNumbers([null, A, A, null, O])).toEqual(["1", "1a", "1b", "2", "3"]);
    expect(quoteLineNumbers([null, null, A])).toEqual(["1", "2", "2a"]);
  });

  it("die Nummern der übrigen Positionen lassen sich vorgeben, etwa für Gruppen (#2259)", () => {
    expect(quoteLineNumbers([null, null, A, O], ["1", "2.1", "2.2"])).toEqual(["1", "2.1", "2.1a", "2.2"]);
  });

  it("eine Alternative ohne Hauptposition bekommt eine eigene Nummer", () => {
    expect(quoteLineNumbers([O, A, null])).toEqual(["1", "2", "3"]);
  });

  it("eine neue Alternative kommt hinter die letzte Alternative ihrer Hauptposition", () => {
    expect(alternativeInsertIndex([null, A, A, null], 0)).toBe(3);
    expect(alternativeInsertIndex([null, A, A, null], 3)).toBe(4);
    expect(alternativeInsertIndex([null, O], 0)).toBe(1);
  });

  it("als optional anbieten geht nicht an der letzten Position, die zur Summe zählt", () => {
    expect(canOfferAsOptional([null, O], 0)).toBe(false);
    expect(canOfferAsOptional([null, null], 1)).toBe(true);
    expect(canOfferAsOptional([null, A, null], 1)).toBe(false);
  });

  it("wird eine Hauptposition optional, werden ihre Alternativen es auch, jede für sich", () => {
    expect(withQuoteLineKind([null, A, A, null, A], 0, O)).toEqual([O, O, O, null, A]);
    expect(quoteLineKindProblem(withQuoteLineKind([null, A, A, null], 0, O).map((kind, i) => ({ position: i + 1, kind })))).toBeNull();
  });

  it("eine Alternative in die Summe aufnehmen, an ihrer Stelle: die folgenden Alternativen gehören dann zu ihr", () => {
    const kinds = withQuoteLineKind([null, A, A, null], 1, null);
    expect(kinds).toEqual([null, null, A, null]);
    expect(quoteLineNumbers(kinds)).toEqual(["1", "2", "2a", "3"]);
  });

  it("eine Alternative in die Summe aufnehmen, hinter ihrer Gruppe: die übrigen bleiben bei der Hauptposition", () => {
    expect(followingAlternatives([null, A, A, null], 1)).toEqual([2]);
    expect(followingAlternatives([null, A, A, null], 2)).toEqual([]);
    const order = alternativeOutOrder([null, A, A, null], 1);
    expect(order).toEqual([0, 2, 1, 3]);
    const kinds = order.map((i) => (i === 1 ? null : [null, A, A, null][i]!));
    expect(quoteLineNumbers(kinds)).toEqual(["1", "1a", "2", "3"]);
  });

  it("für eine normale Position oder eine Alternative ohne Hauptposition gibt es keine folgenden Alternativen", () => {
    expect(followingAlternatives([null, A, A, null], 0)).toEqual([]);
    expect(followingAlternatives([O, A, A], 1)).toEqual([]);
  });

  it("entfernen geht nicht, wenn danach keine Position mehr zur Summe zählt", () => {
    expect(canRemoveQuoteLine([null, O], 0)).toBe(false);
    expect(canRemoveQuoteLine([null, A, O], 0)).toBe(true);
    expect(canRemoveQuoteLine([null, null, O], 0)).toBe(true);
    expect(canRemoveQuoteLine([null, O], 1)).toBe(true);
  });

  it("eine optionale Position in die Summe aufnehmen ändert nur sie", () => {
    expect(withQuoteLineKind([null, O, O], 1, null)).toEqual([null, null, O]);
  });

  it("wird eine Hauptposition gelöscht, rückt ihre erste Alternative nach", () => {
    expect(withoutQuoteLine([null, null, A, A, O], 1)).toEqual([null, null, A, O]);
    expect(withoutQuoteLine([null, A], 0)).toEqual([null]);
    expect(withoutQuoteLine([null, A, A], 1)).toEqual([null, A]);
    expect(withoutQuoteLine([null, O, null], 1)).toEqual([null, null]);
  });
});
