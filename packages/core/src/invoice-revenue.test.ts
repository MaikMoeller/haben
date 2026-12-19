import { describe, expect, it } from "vitest";
import { schlussErloesPositionen } from "./invoice-revenue.ts";

describe("Kostenstellenanteile einer Schlussrechnung", () => {
  it("erhält einen Abzug zu einem Satz ohne Leistungsposition ohne Kostenstelle (#2521)", () => {
    const teile = schlussErloesPositionen(
      [
        { taxRate: 1900, net: 10_000, kost1: "A" },
        { taxRate: 700, net: -2_000, deductionOf: "abschlag" },
      ],
      [
        { rate: 1900, base: 10_000, tax: 1_900 },
        { rate: 700, base: -2_000, tax: -140 },
      ],
      new Map([["abschlag", [{ rate: 700, base: 2_000, tax: 140 }]]]),
    );
    expect(teile.get("abschlag")).toEqual([{ taxRate: 700, net: 2_000 }]);
    expect(teile.get(null)).toEqual([
      { taxRate: 1900, net: 10_000, kost1: "A" },
      { taxRate: 700, net: -2_000 },
    ]);
  });
});
