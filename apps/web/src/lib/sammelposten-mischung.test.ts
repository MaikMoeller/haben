import { describe, expect, it } from "vitest";
import { type Anschaffung, sammelpostenMischungen, sammelpostenMischungText } from "./sammelposten-mischung.ts";

const anschaffung = (name: string, sammelposten: boolean, betrieb: Anschaffung["betrieb"] = null): Anschaffung => ({ name, sammelposten, betrieb });

describe("Sammelposten und andere Abschreibung im selben Jahr (#3923)", () => {
  it("nennt die Anschaffungen im Sammelposten und die daneben", () => {
    expect(sammelpostenMischungen([anschaffung("Monitor", false), anschaffung("Schreibtisch", true)])).toEqual([
      { betrieb: null, sammelposten: ["Schreibtisch"], anders: ["Monitor"] },
    ]);
  });

  it("ohne Anschaffung daneben oder ohne Sammelposten kein Eintrag", () => {
    expect(sammelpostenMischungen([])).toEqual([]);
    expect(sammelpostenMischungen([anschaffung("Monitor", false)])).toEqual([]);
    expect(sammelpostenMischungen([anschaffung("Schreibtisch", true)])).toEqual([]);
  });

  it("vergleicht nur innerhalb eines Betriebs", () => {
    const a = { id: "a", name: "Beratung" };
    const b = { id: "b", name: "Lehre" };
    expect(sammelpostenMischungen([anschaffung("Monitor", false, a), anschaffung("Schreibtisch", true, b)])).toEqual([]);
    expect(sammelpostenMischungen([anschaffung("Monitor", false, a), anschaffung("Schreibtisch", true, b), anschaffung("Regal", true, a)])).toEqual([
      { betrieb: a, sammelposten: ["Regal"], anders: ["Monitor"] },
    ]);
  });

  it("nennt gleiche Namen einmal", () => {
    expect(sammelpostenMischungen([anschaffung("Stuhl", false), anschaffung("Stuhl", false), anschaffung("Regal", true)])[0]!.anders).toEqual(["Stuhl"]);
  });

  it("Text: erst die Folge, dann die Anschaffungen und die Regel mit Fundstelle, mit Betrieb dessen Name", () => {
    const text = sammelpostenMischungText({ betrieb: null, sammelposten: ["Schreibtisch"], anders: ["Monitor", "Stuhl"] });
    expect(text).toMatch(
      /^Die Abschreibungen des Jahres passen vielleicht nicht zusammen: Im Sammelposten \(über fünf Jahre verteilt\): „Schreibtisch“\. Anders abgesetzt: „Monitor“, „Stuhl“\./,
    );
    expect(text).toContain("über 250\u00a0€ bis 1.000\u00a0€ netto");
    expect(text).toContain("§\u00a06 Abs.\u00a02a Satz\u00a05 EStG");
    expect(sammelpostenMischungText({ betrieb: { id: "a", name: "Lehre" }, sammelposten: ["Regal"], anders: ["Stuhl"] })).toMatch(
      /^Betrieb „Lehre“: Die Abschreibungen .* „Regal“\. Anders abgesetzt: „Stuhl“\./,
    );
  });

  it("Text: gekürzt bis sechs Namen alle, darüber die ersten fünf und die Zahl der übrigen; sonst immer alle", () => {
    const namen = (n: number) => Array.from({ length: n }, (_, i) => `Stuhl ${i + 1}`);
    const mischung = (n: number) => ({ betrieb: null, sammelposten: ["Regal"], anders: namen(n) });
    const text = (n: number) => sammelpostenMischungText(mischung(n), { gekuerzt: true });
    expect(text(6)).toContain("„Stuhl 5“, „Stuhl 6“.");
    expect(text(7)).toContain("„Stuhl 5“ und 2 weitere.");
    expect(text(7)).not.toContain("Stuhl 6");
    expect(sammelpostenMischungText(mischung(7))).toContain("„Stuhl 5“, „Stuhl 6“, „Stuhl 7“.");
  });
});
