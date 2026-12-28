import { describe, expect, it } from "vitest";
import {
  anlageAendern,
  anlageEntfernen,
  type AnlageAngabe,
  anlageDerPosition,
  anlagenAusBeleg,
  anlagenFuerSpeichern,
  jePositionEineAnlage,
  neueAnlageFuer,
} from "./-beleg-anlagen.ts";
import { neuePosition, type PositionState } from "./-beleg-positionen.ts";

// Mehrere Anlagegüter aus einem Beleg (#1469): Anlagen des Formulars und die Position, die zu ihnen gehört

const position = (description: string, betrag: string, rest: Partial<PositionState> = {}): PositionState => ({
  ...neuePosition([], 1900, betrag),
  category: "anlage",
  description,
  ...rest,
});
const anlage = (key: number, name: string, rest: Partial<AnlageAngabe> = {}): AnlageAngabe => ({
  key,
  assetId: null,
  name,
  kind: "sonstiges",
  method: "linear",
  years: "5",
  ...rest,
});

describe("Anlagegüter im Belegformular (#1469)", () => {
  it("lädt die gespeicherten Anlagen; ohne eine steht genau eine leere da", () => {
    const geladen = anlagenAusBeleg({ name: "Kaltgetränkeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 66 }, [
      { name: "Kartenleser", kind: "sonstiges", method: "gwg", usefulLifeMonths: null },
    ]);
    expect(geladen.map(({ name, method, years }) => [name, method, years])).toEqual([
      ["Kaltgetränkeautomat", "linear", "5.5"],
      ["Kartenleser", "gwg", ""],
    ]);
    expect(anlagenAusBeleg(null, null).map(({ name, kind, method }) => [name, kind, method])).toEqual([["", "edv", "digital"]]);
  });

  it("vorhandene Anlage (#3938): bleibt beim Aufteilen am ersten Anlagegut, gespeichert mit ihrer Nummer", () => {
    const [geladen] = anlagenAusBeleg({ name: "Automat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60, assetId: "a1" }, null);
    expect(geladen!.assetId).toBe("a1");
    const { anlagen, positionen } = jePositionEineAnlage([geladen!], [position("Aufsatz", "600"), position("Kartenleser", "300")]);
    expect(anlagen.map((a) => [a.name, a.assetId])).toEqual([
      ["Automat", "a1"],
      ["Kartenleser", null],
    ]);
    expect(neueAnlageFuer([geladen!], positionen, positionen[0]!.key).anlagen[1]!.assetId).toBeNull();
    const { asset, furtherAssets } = anlagenFuerSpeichern(anlagen, positionen, "Automaten GmbH");
    expect(asset).toMatchObject({ name: "Automat", assetId: "a1" });
    expect(furtherAssets[0]).not.toHaveProperty("assetId");
  });

  it("macht aus jeder Position ein Anlagegut mit ihrer Beschreibung und den Angaben des ersten", () => {
    const positionen = [position("Kaltgetränkeautomat", "9000"), position("Heißgetränkeautomat", "14000"), position("Zubehör", "300")];
    const { anlagen, positionen: danach } = jePositionEineAnlage([anlage(1, "")], positionen);
    expect(anlagen.map(({ name, kind, years }) => [name, kind, years])).toEqual([
      ["Kaltgetränkeautomat", "sonstiges", "5"],
      ["Heißgetränkeautomat", "sonstiges", "5"],
      ["Zubehör", "sonstiges", "5"],
    ]);
    expect(danach.map((p) => anlageDerPosition(p, anlagen))).toEqual(anlagen);
  });

  it("behält den schon eingetragenen Namen des ersten Anlageguts", () => {
    const { anlagen } = jePositionEineAnlage([anlage(1, "Automat Halle")], [position("Pos. 1", "1"), position("Pos. 2", "2")]);
    expect(anlagen.map((a) => a.name)).toEqual(["Automat Halle", "Pos. 2"]);
  });

  it("Positionen eines entfernten Anlageguts gehören zum ersten", () => {
    const positionen = [position("A", "1", { anlage: 1 }), position("B", "2", { anlage: 2 }), position("C", "3", { anlage: 3 })];
    const danach = anlageEntfernen([anlage(1, "A"), anlage(2, "B"), anlage(3, "C")], positionen, 2);
    expect(danach.anlagen.map((a) => a.name)).toEqual(["A", "C"]);
    expect(danach.positionen.map((p) => anlageDerPosition(p, danach.anlagen)?.name)).toEqual(["A", "A", "C"]);
  });

  it("legt für eine Position ein weiteres Anlagegut an", () => {
    const positionen = [position("Automat", "1"), position("Kartenleser", "2")];
    const danach = neueAnlageFuer([anlage(1, "Automat")], positionen, positionen[1]!.key);
    expect(danach.anlagen.map((a) => a.name)).toEqual(["Automat", "Kartenleser"]);
    expect(danach.positionen.map((p) => anlageDerPosition(p, danach.anlagen)?.name)).toEqual(["Automat", "Kartenleser"]);
  });

  it("eine andere Art setzt Abschreibung und Nutzungsdauer wie bisher auf ihren Vorschlag", () => {
    expect(anlageAendern([anlage(1, "A")], 1, { kind: "kfz" })[0]).toMatchObject({ kind: "kfz", method: "linear", years: "6" });
    expect(anlageAendern([anlage(1, "A")], 1, { kind: "transport" })[0]).toMatchObject({ years: "" });
  });

  it("speichert die erste Anlage wie bisher, weitere dazu und je Position ihre Nummer", () => {
    const positionen = [position("Automat", "1", { anlage: 7 }), position("Zubehör", "2", { anlage: 7 }), position("Leser", "3", { anlage: 9 })];
    const gespeichert = anlagenFuerSpeichern([anlage(7, "Automat"), anlage(9, "", { method: "gwg" })], positionen, "Automaten GmbH");
    expect(gespeichert.asset).toEqual({ name: "Automat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60 });
    // Ohne Bezeichnung die Beschreibung der ersten Position
    expect(gespeichert.furtherAssets).toEqual([{ name: "Leser", kind: "sonstiges", method: "gwg", usefulLifeMonths: null }]);
    expect(positionen.map((p) => gespeichert.nummern.get(p.key))).toEqual([1, 1, 2]);
  });

  it("eine einzige Anlage nennt an den Positionen keine Nummer und heißt ohne Namen wie der Lieferant", () => {
    const positionen = [position("Automat", "1"), position("Zubehör", "2")];
    const gespeichert = anlagenFuerSpeichern([anlage(1, "")], positionen, "Automaten GmbH");
    expect([gespeichert.asset.name, gespeichert.furtherAssets, gespeichert.nummern.size]).toEqual(["Automaten GmbH", [], 0]);
  });
});
