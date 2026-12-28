import { describe, expect, it } from "vitest";
import { offenInBelegwaehrung, summenJeWaehrung } from "./offene-rechnungen.ts";

describe("offener Betrag in der Währung der Rechnung (#4060)", () => {
  it("nennt ohne Zahlung den vollen Betrag der Rechnung, auch wenn der Kurs gerundet hat", () => {
    // 3.200,00 USD zu 1,16 sind 2.758,62 €
    expect(offenInBelegwaehrung({ brutto: 320_000, bruttoEuro: 275_862, offenEuro: 275_862 })).toBe(320_000);
  });

  it("rechnet den Rest nach einer Teilzahlung im Verhältnis der Euro-Beträge um", () => {
    expect(offenInBelegwaehrung({ brutto: 320_000, bruttoEuro: 275_862, offenEuro: 137_931 })).toBe(160_000);
    // 100,00 € von 275,86 € offen: 320,00 × 10000 / 27586 = 116,0009…
    expect(offenInBelegwaehrung({ brutto: 32_000, bruttoEuro: 27_586, offenEuro: 10_000 })).toBe(11_600);
  });

  it("behält das Vorzeichen: Erstattung und Überzahlung sind negativ", () => {
    expect(offenInBelegwaehrung({ brutto: -320_000, bruttoEuro: -275_862, offenEuro: -137_931 })).toBe(-160_000);
    expect(offenInBelegwaehrung({ brutto: 320_000, bruttoEuro: 275_862, offenEuro: -27_586 })).toBe(-32_000);
  });

  it("rechnet große Beträge ohne Gleitkomma und kommt mit einem Euro-Betrag von null zurecht", () => {
    expect(offenInBelegwaehrung({ brutto: 900_719_925_474_099, bruttoEuro: 900_719_925_474_097, offenEuro: 900_719_925_474_097 })).toBe(900_719_925_474_099);
    expect(offenInBelegwaehrung({ brutto: 0, bruttoEuro: 0, offenEuro: 0 })).toBe(0);
  });
});

describe("Summen je Währung (#4060)", () => {
  it("rechnet Währungen nie zusammen, Euro zuerst, danach nach Kürzel", () => {
    expect(
      summenJeWaehrung([
        { waehrung: "USD", offen: 320_000 },
        { waehrung: "EUR", offen: 119_000 },
        { waehrung: "CHF", offen: 5_000 },
        { waehrung: "EUR", offen: -19_000 },
      ]),
    ).toEqual([
      { waehrung: "EUR", offen: 100_000 },
      { waehrung: "CHF", offen: 5_000 },
      { waehrung: "USD", offen: 320_000 },
    ]);
    expect(summenJeWaehrung([])).toEqual([]);
  });
});
