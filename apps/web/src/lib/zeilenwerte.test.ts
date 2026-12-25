import { EUER_FIELDS } from "@haben/elster/euer-felder";
import { describe, expect, it } from "vitest";
import { ERKLAERTE_ZEILEN, zeilenFelder } from "./zeilenwerte.ts";

describe("erklärte Zeilen (#997)", () => {
  it("nimmt jede Zeile der Anlage EÜR auf, die Haben selbst übermittelt (EUER_FIELDS)", () => {
    // Haben schreibt auch E6004101 und E6004301 ins XML (packages/elster/src/euer-erklaerung.ts); eine außerhalb
    // abgegebene Erklärung kann sie also ebenso enthalten
    const felder = new Set(zeilenFelder("euer"));
    expect(Object.keys(EUER_FIELDS).filter((k) => !felder.has(k))).toEqual([]);
  });

  // Zeilenwerte zur Einkommensteuer nimmt Haben nicht mehr an; die Erklärung geht in Mein ELSTER ab (#2739)
  it("führt nur Umsatzsteuer und Anlage EÜR", () => {
    expect(Object.keys(ERKLAERTE_ZEILEN)).toEqual(["ust", "euer"]);
  });

  // Der Vordruck druckt die Schlusszeile ohne Richtung, die Vermerke führen Erstattungen negativ (#1072, #1076)
  it("führt beide Spalten der Zeile 65 der Anlage EÜR (#1072, #2944)", () => {
    // Im Protokoll steht "Aufwendungen für ein häusliches Arbeitszimmer" mit einem Betrag; ohne eigene Zeile fehlt
    // er in der Aufstellung und die Einzelzeilen ergeben weniger als die Summe der Betriebsausgaben
    const zeile = ERKLAERTE_ZEILEN.euer.find((z) => z.field === "arbeitszimmer");
    expect(zeile?.text).toBe("Aufwendungen für ein häusliches Arbeitszimmer (abziehbar)");
    expect(ERKLAERTE_ZEILEN.euer.find((z) => z.field === "arbeitszimmerNichtAbziehbar")?.text).toBe(
      "Aufwendungen für ein häusliches Arbeitszimmer (nicht abziehbar)",
    );
    expect(zeilenFelder("euer")).toContain("arbeitszimmer");
  });

  it("meint die Spalte „abziehbar“ und steht wie im Vordruck vor der Tagespauschale (#1072)", () => {
    // Die Zeile hat zwei Spalten: nicht abziehbar (E6005102) und abziehbar (E6003101); zur Summe der Betriebsausgaben
    // zählt nur die zweite (ERiC-Prüfplugin EUER 2025, /EUER/BAus/Beschr_abziehbar/Abziehbar/Arbeitszimmer/Sum/E6003101)
    const felder = zeilenFelder("euer");
    expect(ERKLAERTE_ZEILEN.euer.find((z) => z.field === "arbeitszimmer")?.text).toBe("Aufwendungen für ein häusliches Arbeitszimmer (abziehbar)");
    expect(felder.indexOf("arbeitszimmer")).toBe(felder.indexOf("tagespauschale") - 1);
  });
  it("nennt jedes Feld genau einmal", () => {
    // Die manuelle Arbeitszimmer-Zeile ist entfallen, seit EUER_FIELDS das Feld selbst kennt; käme sie zurück,
    // stünde das Feld doppelt in der Aufstellung und die Zeilen ergäben mehr als die Summe
    const felder = zeilenFelder("euer");
    expect(new Set(felder).size).toBe(felder.length);
  });
});
