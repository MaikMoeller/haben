import { describe, expect, it } from "vitest";
import { assetDateIssue } from "./anlagedatum.ts";

describe("assetDateIssue (#3804)", () => {
  it("nimmt Tage bis Ende 2100, ein leeres Feld meldet das Formular selbst", () => {
    for (const datum of ["2026-05-01", "2100-12-31", "", null]) expect(assetDateIssue(datum)).toBeNull();
    for (const datum of ["2101-01-01", "9999-05-01"]) expect(assetDateIssue(datum)).toBe("Wähle einen Tag bis zum 31.12.2100.");
  });
});
