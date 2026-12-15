import { computeUstva } from "@haben/core";
import { describe, expect, it } from "vitest";
import { ustvaAusfuellliste } from "./ausfuellliste.ts";

describe("Ausfüllliste für Mein ELSTER", () => {
  it("nennt nur Felder mit Wert, in der Reihenfolge des Formulars und wie man sie eintippt", () => {
    const liste = ustvaAusfuellliste(computeUstva({ kz81: 234_567, kz86: 0, kz21: 100_050, kz66: 12_345, kz46: 50_099, kz47: 9_519 }), false);
    expect(liste.felder.map((f) => f.kz)).toEqual([81, 46, 47, 21, 66]);
    expect(liste.felder.map((f) => f.eingabe)).toEqual(["2345", "500", "95,19", "1000", "123,45"]);
    expect(liste.zumVergleich).toEqual([
      { bezeichnung: "Steuer zu Kz 81", wert: "445,55" },
      { bezeichnung: "Kz 83 Verbleibende Umsatzsteuer-Vorauszahlung", wert: "417,29" },
    ]);
  });

  it("setzt Kz 10 bei einer berichtigten Anmeldung und nennt einen Überschuss als solchen", () => {
    const liste = ustvaAusfuellliste(computeUstva({ kz81: 0, kz86: 0, kz66: 1_005 }), true);
    expect(liste.felder).toEqual([
      { kz: 10, abschnitt: "Allgemeine Angaben", bezeichnung: "Berichtigte Anmeldung", eingabe: "1" },
      expect.objectContaining({ kz: 66, eingabe: "10,05" }),
    ]);
    expect(liste.zumVergleich).toEqual([{ bezeichnung: "Kz 83 Verbleibender Überschuss", wert: "-10,05" }]);
  });

  it("nennt § 13b nur als Paar wie das XML: Bemessungsgrundlage unter 1 € mit 0, fehlende Steuer mit 0,00 (#2456)", () => {
    const nurSteuer = ustvaAusfuellliste(computeUstva({ kz81: 0, kz86: 0, kz66: 0, kz46: 50, kz47: 10, kz84: 99, kz85: 19 }), false);
    expect(nurSteuer.felder.map((f) => [f.kz, f.eingabe])).toEqual([
      [46, "0"],
      [47, "0,10"],
      [84, "0"],
      [85, "0,19"],
    ]);
    const nurBasis = ustvaAusfuellliste(computeUstva({ kz81: 0, kz86: 0, kz66: 0, kz46: 12_300, kz47: 0 }), false);
    expect(nurBasis.felder.map((f) => [f.kz, f.eingabe])).toEqual([
      [46, "123"],
      [47, "0,00"],
    ]);
  });

  it("nennt die Berichtigung nach § 15a nach den übrigen Vorsteuern, zurückzuzahlen mit Minus (Kz 64, #3144)", () => {
    const liste = ustvaAusfuellliste(computeUstva({ kz81: 0, kz86: 0, kz66: 1_000, kz67: 500, kz64: -22_250_00 }), false);
    expect(liste.felder.map((f) => [f.kz, f.eingabe])).toEqual([
      [66, "10,00"],
      [67, "5,00"],
      [64, "-22250,00"],
    ]);
    expect(liste.felder.at(-1)).toMatchObject({ abschnitt: "Abziehbare Vorsteuerbeträge", bezeichnung: "Berichtigung des Vorsteuerabzugs (§ 15a UStG)" });
  });

  it("schreibt negative Bemessungsgrundlagen mit Minus", () => {
    const liste = ustvaAusfuellliste(computeUstva({ kz81: -50_000, kz86: 0, kz66: 0 }), false);
    expect(liste.felder).toEqual([expect.objectContaining({ kz: 81, eingabe: "-500" })]);
  });
});
