import { describe, expect, it } from "vitest";
import { liquiditaetsVorschau, type LiquiditaetsPosten } from "./liquiditaet.ts";
import { aufnahmeWoche, momentaufnahme } from "./liquiditaet-momentaufnahme.ts";

const posten = (datum: string, betrag: number, richtung: "ein" | "aus", art: LiquiditaetsPosten["quelle"]["art"]): LiquiditaetsPosten => ({
  datum,
  betrag,
  richtung,
  text: "RE-1 · Muster GmbH",
  quelle: { art, id: "x1" },
  sicherheit: "erwartet",
});

describe("Momentaufnahme der Liquiditätsvorschau (#2539)", () => {
  // Mittwoch, 07.01.2026: 13 Wochen bis Dienstag, 07.04.2026
  const vorschau = liquiditaetsVorschau({
    heute: "2026-01-07",
    horizont: "13w",
    start: 1_000_000,
    posten: [
      posten("2026-01-08", 200_000, "ein", "rechnung"),
      posten("2026-01-09", 50_000, "aus", "rechnung"),
      posten("2026-01-09", 30_000, "aus", "beleg"),
      posten("2026-01-12", 100_000, "aus", "lohn"),
      posten("2026-04-07", 1_000, "aus", "beleg"),
      posten("2026-04-08", 9_999, "aus", "beleg"),
    ],
  });
  const aufnahme = momentaufnahme(vorschau);

  it("Startstand und ein Tagesendstand je Tag der 13 Wochen, ohne Posten der vom Vortag", () => {
    expect([aufnahme.datum, aufnahme.start]).toEqual(["2026-01-07", 1_000_000]);
    expect(aufnahme.tage).toHaveLength(91);
    expect(aufnahme.tage.slice(0, 7)).toEqual([1_000_000, 1_200_000, 1_120_000, 1_120_000, 1_120_000, 1_020_000, 1_020_000]);
    expect(aufnahme.tage.at(-1)).toBe(1_019_000);
    expect(aufnahme.tage.at(-1)).toBe(vorschau.ende);
  });

  it("Summe je Quelle und Woche, Ausgänge negativ, ohne Posten eine leere Woche", () => {
    expect(aufnahme.wochen.slice(0, 3)).toEqual([
      { von: "2026-01-07", bis: "2026-01-11", quellen: { rechnung: 150_000, beleg: -30_000 } },
      { von: "2026-01-12", bis: "2026-01-18", quellen: { lohn: -100_000 } },
      { von: "2026-01-19", bis: "2026-01-25", quellen: {} },
    ]);
    expect(aufnahme.wochen.at(-1)).toEqual({ von: "2026-04-06", bis: "2026-04-07", quellen: { beleg: -1_000 } });
  });

  it("enthält weder Namen noch Einzelposten", () => {
    expect(JSON.stringify(aufnahme)).not.toMatch(/Muster|RE-1|x1/);
  });
});

describe("Woche einer Aufnahme", () => {
  it.each([
    ["2026-01-05", "2026-01-05"],
    ["2026-01-11", "2026-01-05"],
    ["2026-01-12", "2026-01-12"],
    // Über den Jahreswechsel
    ["2026-01-01", "2025-12-29"],
  ])("die Woche von %s beginnt am Montag, %s", (tag, montag) => {
    expect(aufnahmeWoche(tag)).toBe(montag);
  });
});
