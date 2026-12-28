import { ABRECHNUNGSOBJEKT_SCHEMATA } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { kontaktReferenzen, OBJEKT_SCHEMATA, REFERENZ_ARTEN, REFERENZ_FELDER, referenzenNachKundenwechsel, referenzWerte } from "./referenzen.ts";

describe("Referenzen nach EN 16931 (#688)", () => {
  it("kennt BT-11 bis BT-19, jede einmal", () => {
    expect(REFERENZ_ARTEN.map((art) => art.bt).sort()).toEqual(["BT-11", "BT-12", "BT-13", "BT-14", "BT-15", "BT-16", "BT-17", "BT-18", "BT-19"]);
    expect(new Set(REFERENZ_FELDER).size).toBe(10);
  });

  it("bietet nur Kennungsschemata an, die die E-Rechnung kennt", () => {
    for (const { code } of OBJEKT_SCHEMATA) expect(ABRECHNUNGSOBJEKT_SCHEMATA.has(code), code).toBe(true);
  });

  it("macht aus Spalten Formularwerte: null und Fehlendes sind leer", () => {
    expect(referenzWerte({ buyerOrderReference: "4500012345", contractReference: null })).toEqual({
      ...Object.fromEntries(REFERENZ_FELDER.map((feld) => [feld, ""])),
      buyerOrderReference: "4500012345",
    });
  });

  it("nimmt vom Kontakt nur Bestellung und Vertrag", () => {
    expect(kontaktReferenzen({ buyerOrderReference: "4500012345" })).toEqual({ buyerOrderReference: "4500012345", contractReference: "" });
    expect(kontaktReferenzen(undefined)).toEqual({ buyerOrderReference: "", contractReference: "" });
  });
});

describe("Bestellung und Vertrag beim Kundenwechsel (#688)", () => {
  const alt = { buyerOrderReference: "B-ALT", contractReference: "V-ALT" };
  const neu = { buyerOrderReference: "B-NEU", contractReference: "V-NEU" };

  it("füllt leere Felder mit der Vorgabe des neuen Kunden", () => {
    expect(referenzenNachKundenwechsel({ buyerOrderReference: " ", contractReference: null }, undefined, neu)).toEqual(neu);
  });

  it("ersetzt die Vorgabe des bisherigen Kunden, auch durch keine", () => {
    expect(referenzenNachKundenwechsel(alt, alt, neu)).toEqual(neu);
    expect(referenzenNachKundenwechsel(alt, alt, null)).toEqual({ buyerOrderReference: "", contractReference: "" });
  });

  it("lässt eine eigene Eingabe stehen, je Feld für sich", () => {
    expect(referenzenNachKundenwechsel({ ...alt, buyerOrderReference: "Abruf 17" }, alt, neu)).toEqual({
      buyerOrderReference: "Abruf 17",
      contractReference: "V-NEU",
    });
  });
});
