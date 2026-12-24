import { describe, expect, it } from "vitest";
import { type GbrGewstWerte, gewstWeichtAb } from "./gbr-gewst-abgabe.ts";

const abgegeben: GbrGewstWerte = {
  hebesatz: 400,
  verlustVorjahr: 0,
  gewinn: 5_860_000,
  sonderergebnis: 0,
  gruppen: [{ art: "unbeweglich", brutto: 100_000, betrag: 50_000 }],
  hinzurechnung: 0,
  kuerzungen: 0,
  ertragVorVerlust: 5_860_000,
  verlustabzug: 0,
  freibetrag: 2_450_000,
  gewerbeertrag: 3_410_000,
  messbetrag: 119_350,
  gewst: 477_400,
  verlustvortrag: 0,
};

describe("Werteblatt gegen den Stand bei der Abgabe", () => {
  // Gesendet werden beide nicht; vor #3816 stand der Messbetrag auf den Cent im Vermerk
  it("übergeht Messbetrag und Gewerbesteuer, die nur anders gerundet sind", () => {
    expect(gewstWeichtAb(abgegeben, { ...abgegeben, messbetrag: 119_300, gewst: 477_200 })).toBe(false);
  });

  it.each([
    "hebesatz",
    "verlustVorjahr",
    "gewinn",
    "sonderergebnis",
    "hinzurechnung",
    "kuerzungen",
    "ertragVorVerlust",
    "verlustabzug",
    "freibetrag",
    "gewerbeertrag",
    "verlustvortrag",
  ] as const)("bemerkt einen anderen Wert bei %s", (feld) => {
    expect(gewstWeichtAb(abgegeben, { ...abgegeben, [feld]: abgegeben[feld] + 1 })).toBe(true);
  });

  it("bemerkt eine andere Gruppe der Hinzurechnung", () => {
    expect(gewstWeichtAb(abgegeben, { ...abgegeben, gruppen: [{ art: "unbeweglich", brutto: 100_002, betrag: 50_001 }] })).toBe(true);
  });

  it("weicht ohne heutiges Werteblatt ab, ohne Abgabe nie", () => {
    expect(gewstWeichtAb(abgegeben, null)).toBe(true);
    expect(gewstWeichtAb(null, abgegeben)).toBe(false);
  });
});
