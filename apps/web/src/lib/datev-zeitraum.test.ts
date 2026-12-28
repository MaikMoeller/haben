import { describe, expect, it } from "vitest";
import { datevZeitraumZuArt } from "./datev-zeitraum.ts";

describe("Zeitraum des DATEV-Exports", () => {
  it.each([
    ["", "jahr"],
    ["01", "m1"],
    ["12", "m12"],
    ["Q4", "q4"],
    ["13", null],
    ["1", null],
    ["Q5", null],
    ["ungueltig", null],
  ])("%j wird %j", (key, art) => expect(datevZeitraumZuArt(key)).toBe(art));
});
