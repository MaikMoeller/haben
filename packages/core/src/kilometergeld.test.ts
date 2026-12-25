import { describe, expect, it } from "vitest";
import { einfacheStrecke, fahrtKilometergeld, fahrtStrecke, fahrzeugLabel, type KilometergeldAnbieter, kilometergeldDE } from "./kilometergeld.ts";
import { LAND_DE } from "./laenderpaket.ts";

const fahrt = (km: number, fahrzeug = "pkw", hinUndZurueck = false, datum = "2026-03-02") =>
  fahrtKilometergeld(kilometergeldDE, { datum, km, fahrzeug, hinUndZurueck });

// Ein Land mit eigener Fahrzeugart und einem Satz, der am Stichtag wechselt
const testanbieter: KilometergeldAnbieter = {
  fahrzeuge: [
    { id: "pkw", label: "Pkw" },
    { id: "fahrrad", label: "Fahrrad" },
  ],
  satz: (datum, fahrzeug) => {
    if (datum < "2025-01-01" || !["pkw", "fahrrad"].includes(fahrzeug)) return null;
    if (fahrzeug === "pkw") return { satz: 50, stand: "test-1" };
    return datum < "2025-07-01" ? { satz: 50, stand: "test-1" } : { satz: 25, stand: "test-2" };
  },
  hinweis: "Testland",
  kurz: "0,50 je km mit dem Pkw",
};

describe("Kilometergeld (#2359)", () => {
  it("Deutschland unverändert: 0,30 € je km mit dem Auto, 0,20 € mit anderen Fahrzeugen, an jedem Datum", () => {
    expect(fahrt(124)?.betrag).toBe(3720);
    expect(fahrt(12.5, "andere")?.betrag).toBe(250);
    expect(fahrt(0)?.betrag).toBe(0);
    expect(fahrt(-3)?.betrag).toBe(0);
    expect(fahrt(10, "pkw", false, "2019-01-01")).toEqual({ einfach: 10_000, strecke: 10_000, satz: 30, stand: "brkg", betrag: 300 });
  });

  it("Strecke auf eine Nachkommastelle wie bisher am Server, hin und zurück doppelt", () => {
    expect(fahrtStrecke(12.34, false)).toBe(12_300);
    expect(fahrtStrecke(12.35, true)).toBe(24_800);
    expect(einfacheStrecke(12.35)).toBe(12_400);
    // Formular und Server rufen dieselbe Funktion: 12,34 km sind 12,3 km, also 3,69 €
    expect(fahrt(12.34)?.betrag).toBe(369);
    expect(fahrt(12.34, "pkw", true)?.betrag).toBe(738);
  });

  it("kein Satz für eine unbekannte Fahrzeugart, auch kein deutscher Ersatz", () => {
    expect(fahrt(10, "fahrrad")).toBeNull();
    expect(fahrt(10, "constructor")).toBeNull();
  });

  it("ein Testanbieter liefert eigene Fahrzeugarten und Sätze je Datum, kaufmännisch gerundet", () => {
    const am = (datum: string, km: number, fahrzeug: string) => fahrtKilometergeld(testanbieter, { datum, km, fahrzeug, hinUndZurueck: false });
    expect(am("2025-06-30", 100, "fahrrad")).toEqual({ einfach: 100_000, strecke: 100_000, satz: 50, stand: "test-1", betrag: 5000 });
    expect(am("2025-07-01", 100, "fahrrad")).toEqual({ einfach: 100_000, strecke: 100_000, satz: 25, stand: "test-2", betrag: 2500 });
    // 2,3 km × 0,25 € = 0,575 € → 0,58 €
    expect(am("2025-07-01", 2.3, "fahrrad")?.betrag).toBe(58);
    expect(am("2024-12-31", 100, "pkw")).toBeNull();
    expect(am("2025-07-01", 100, "andere")).toBeNull();
    expect(fahrzeugLabel(testanbieter, "fahrrad")).toBe("Fahrrad");
  });

  it("Länderpaket: Standard LAND_DE nutzt das deutsche Kilometergeld", () => {
    expect(LAND_DE.kilometergeld).toBe(kilometergeldDE);
  });
});
