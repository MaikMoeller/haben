import { describe, expect, it } from "vitest";
import { csvField } from "./csv.ts";

describe("csvField im Jahresarchiv", () => {
  it("setzt das Hochkomma auch vor einen führenden Zeilenumbruch", () => {
    expect(csvField("\n=2+3")).toBe('"\'\n=2+3"');
    expect(csvField("\nNotiz")).toBe('"\'\nNotiz"');
  });

  it("lässt Zeilenumbrüche im Text und negative Beträge unverändert", () => {
    expect(csvField("Zeile 1\nZeile 2")).toBe('"Zeile 1\nZeile 2"');
    expect(csvField("-12,50")).toBe("-12,50");
  });
});
