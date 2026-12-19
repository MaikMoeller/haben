import { euerErgebnis } from "@haben/core";
import { describe, expect, it } from "vitest";
import { euerAbschlussDifferenzen, euerBeitragszeilen, euerZeilenSummen } from "./kostenstellen-euer-summen.ts";

describe("Amtliche EÜR-Zeilen der Kostenstellenauswertung", () => {
  it("unterscheidet Umsatzsteuererstattungen und Aufhebungen von Einnahmen und Ausgaben", () => {
    const zeilen = euerBeitragszeilen({
      zeilen: {
        einnahmenSteuerpflichtig: -30,
        erstatteteUst: 20,
        gezahlteUst: -12,
        "ausgabe:buero": -7,
        vorsteuer: 0,
      },
    });
    expect(zeilen).toEqual([
      { key: "einnahmenSteuerpflichtig", art: "einnahme", betrag: -30 },
      { key: "erstatteteUst", art: "einnahme", betrag: 20 },
      { key: "gezahlteUst", art: "ausgabe", betrag: -12 },
      { key: "ausgabe:buero", art: "ausgabe", betrag: -7 },
    ]);
    expect(euerZeilenSummen(zeilen)).toEqual({ einnahmen: -10, ausgaben: -19, saldo: 9 });
  });

  it("gleicht Journalbeiträge je Zeile mit der EÜR einschließlich Jahreswerten aus dem Anlagenverzeichnis ab", () => {
    const beitraege = euerBeitragszeilen({
      zeilen: { einnahmenSteuerpflichtig: 1_000, vorsteuer: 20, afa: 50, gwg: 10, privateKfz: 40 },
    });
    const ergebnis = euerErgebnis(
      2026,
      new Map([
        ["einnahmenSteuerpflichtig", 1_000],
        ["vorsteuer", 20],
      ]),
      { einnahmen: [], ausgaben: [] },
      { bewirtungNichtAbziehbar: 0, geschenkeNichtAbziehbar: 0, gewerbesteuerNichtAbziehbar: 0 },
      { afa: 70, gwg: 0, sammelposten: 0, restbuchwert: 0 },
      { privateKfz: 60, anlagenabgang: 5, ustEntnahmen: 3 },
    );
    const differenzen = euerAbschlussDifferenzen(beitraege, ergebnis);
    expect(differenzen).toEqual([
      { key: "afa", art: "ausgabe", betrag: 20 },
      { key: "gwg", art: "ausgabe", betrag: -10 },
      { key: "privateKfz", art: "einnahme", betrag: 20 },
      { key: "anlagenabgang", art: "einnahme", betrag: 5 },
      { key: "ustEntnahmen", art: "einnahme", betrag: 3 },
    ]);
    expect(euerZeilenSummen([...beitraege, ...differenzen])).toEqual({
      einnahmen: ergebnis.totalEinnahmen,
      ausgaben: ergebnis.totalAusgaben,
      saldo: ergebnis.gewinn,
    });
  });
});
