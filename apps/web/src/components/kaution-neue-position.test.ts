import { expect, it } from "vitest";
import { emptyLine, type LineState, parseLine, toLineState } from "../lib/editor-lines.ts";
import { appendLine, kautionActions } from "./QuoteLines.tsx";

const anhaengen = (lines: LineState[]): LineState[] => {
  let stand = lines;
  const setLines = (next: LineState[] | ((prev: LineState[]) => LineState[])) => {
    stand = typeof next === "function" ? next(stand) : next;
  };
  appendLine({ lines, setLines, setDirty: () => {}, fixedRate: null, quote: false } as never);
  return stand;
};
const gespeichertUndGeoeffnet = (line: LineState) => {
  const { valid: _valid, discountError: _error, ...eingabe } = parseLine(line);
  return toLineState(eingabe);
};

// Miete 19 %, darunter die Kaution. Die nächste Leistung im Entwurf ist keine Leistung zu 0 % (§ 12 Abs. 1 UStG)
const miete = { ...emptyLine("Psch.", 1900), description: "Miete", quantity: "1", unitPrice: "100,00" };
const kaution = { ...emptyLine("Psch.", 1900), description: "Kaution", quantity: "1", unitPrice: "200,00", kaution: true };

it("neue Position nach einer Kaution, Entwurf noch nicht gespeichert: 19 %", () => {
  expect(anhaengen([miete, kaution]).at(-1)).toMatchObject({ taxRate: 1900 });
});

it("neue Position nach einer Kaution im gespeicherten und wieder geöffneten Entwurf: 19 %", () => {
  const [, , neu] = anhaengen([gespeichertUndGeoeffnet(miete), gespeichertUndGeoeffnet(kaution)]);
  expect(neu).toMatchObject({ taxRate: 1900 });
  expect(neu!.kaution ?? false).toBe(false);
});

it("nach dem Öffnen wird aus der Kaution wieder eine Leistung mit dem Satz der Behandlung, sonst 19 %", () => {
  const satz = (fixedRate: 0 | null) => {
    let patch: Partial<LineState> = {};
    const editor = { kind: "rechnung", variant: null, fixedRate, updateLine: (_: number, neu: Partial<LineState>) => (patch = neu) };
    kautionActions(editor as never, gespeichertUndGeoeffnet(kaution))[0]!.onSelect!();
    return patch;
  };
  expect(satz(null)).toEqual({ kaution: false, taxRate: 1900 });
  expect(satz(0)).toEqual({ kaution: false, taxRate: 0 });
});
