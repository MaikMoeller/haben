import { describe, expect, it } from "vitest";
import { liquiditaetsVorschau, type LiquiditaetsPosten } from "./liquiditaet.ts";
import { momentaufnahme } from "./liquiditaet-momentaufnahme.ts";
import { type Bewegung, rueckblick } from "./liquiditaet-rueckblick.ts";

const posten = (datum: string, cent: number, art: LiquiditaetsPosten["quelle"]["art"]): LiquiditaetsPosten => ({
  datum,
  betrag: Math.abs(cent),
  richtung: cent > 0 ? "ein" : "aus",
  text: "Posten",
  quelle: { art, id: "x1" },
  sicherheit: "erwartet",
});

// Montag, 05.01.2026: 13 Wochen bis Sonntag, 05.04.2026
const aufnahme = momentaufnahme(
  liquiditaetsVorschau({
    heute: "2026-01-05",
    horizont: "13w",
    start: 1_000_000,
    posten: [
      posten("2026-01-07", 600_000, "rechnung"),
      posten("2026-01-08", 100_000, "wiederkehrend"),
      posten("2026-01-09", -200_000, "dauerbeleg"),
      posten("2026-01-12", -50_000, "umsatzsteuer"),
      posten("2026-02-02", -200_000, "dauerbeleg"),
    ],
  }),
);

const bewegungen: Bewegung[] = [
  { datum: "2026-01-08", gruppe: "rechnungen", betrag: 100_000 },
  { datum: "2026-01-09", gruppe: "belege", betrag: -210_000 },
  { datum: "2026-01-12", gruppe: "steuern", betrag: -50_000 },
  { datum: "2026-01-13", gruppe: "andere", betrag: -30_000 },
  { datum: "2026-01-20", gruppe: "rechnungen", betrag: 600_000 },
];
const mit = (bekanntBis: string | null, raster: "woche" | "monat" = "woche", start = 1_000_000) =>
  rueckblick({ aufnahme, start: bekanntBis === null ? null : start, bewegungen, bekanntBis, raster });

describe("Rückblick auf eine Momentaufnahme (#2539)", () => {
  it("vergleicht je Woche den vorhergesagten mit dem tatsächlichen Stand am letzten Tag", () => {
    const r = mit("2026-01-18");
    expect(r.zeitraeume).toHaveLength(13);
    expect(r.zeitraeume.slice(0, 3)).toEqual([
      { von: "2026-01-05", bis: "2026-01-11", stichtag: "2026-01-11", erwartet: 1_500_000, tatsaechlich: 890_000, abweichung: -610_000 },
      { von: "2026-01-12", bis: "2026-01-18", stichtag: "2026-01-18", erwartet: 1_450_000, tatsaechlich: 810_000, abweichung: -640_000 },
      { von: "2026-01-19", bis: "2026-01-25", stichtag: "2026-01-25", erwartet: 1_450_000, tatsaechlich: null, abweichung: null },
    ]);
  });

  it("vergleicht eine angefangene Woche am letzten bekannten Tag", () => {
    expect(mit("2026-01-08").zeitraeume[0]).toEqual({
      von: "2026-01-05",
      bis: "2026-01-11",
      stichtag: "2026-01-08",
      erwartet: 1_700_000,
      tatsaechlich: 1_100_000,
      abweichung: -600_000,
    });
  });

  it("teilt nach Monaten, der erste und der letzte angeschnitten", () => {
    const r = mit("2026-02-01", "monat");
    expect(r.zeitraeume.map((z) => [z.von, z.bis, z.abweichung])).toEqual([
      ["2026-01-05", "2026-01-31", -40_000],
      ["2026-02-01", "2026-02-28", -40_000],
      ["2026-03-01", "2026-03-31", null],
      ["2026-04-01", "2026-04-05", null],
    ]);
  });

  it("nennt die Gründe je Gruppe über die abgeschlossenen Wochen, die größte Abweichung zuerst", () => {
    // Dienstag: Die dritte Woche läuft noch, ihre Summen je Quelle sind nur für die ganze Woche gespeichert
    const { gruende } = mit("2026-01-20");
    expect(gruende).toEqual({
      bis: "2026-01-18",
      start: 0,
      zeilen: [
        { gruppe: "rechnungen", erwartet: 700_000, tatsaechlich: 100_000, abweichung: -600_000 },
        { gruppe: "andere", erwartet: 0, tatsaechlich: -30_000, abweichung: -30_000 },
        { gruppe: "belege", erwartet: -200_000, tatsaechlich: -210_000, abweichung: -10_000 },
        { gruppe: "steuern", erwartet: -50_000, tatsaechlich: -50_000, abweichung: 0 },
      ],
      abweichung: -640_000,
    });
  });

  it.each(["2026-01-11", "2026-01-18", "2026-01-25", "2026-02-08"])("Startstand und Gründe ergeben am %s genau die Abweichung des Kontostands", (bis) => {
    // Der Import war bei der Aufnahme älter: 25 € weniger auf dem Konto als gedacht
    const { gruende, zeitraeume } = mit(bis, "woche", 997_500);
    expect(gruende?.start).toBe(-2_500);
    const summe = gruende!.zeilen.reduce((s, z) => s + z.abweichung, gruende!.start);
    expect(summe).toBe(gruende!.abweichung);
    expect(summe).toBe(zeitraeume.find((z) => z.bis === bis)!.abweichung);
  });

  it("gibt vor dem Ende der ersten Woche noch keine Gründe und ohne bekannten Tag keine Ist-Werte an", () => {
    expect(mit("2026-01-08").gruende).toBeNull();
    const ohne = mit(null);
    expect(ohne.gruende).toBeNull();
    expect(ohne.tage).toEqual([]);
    expect(ohne.zeitraeume.every((z) => z.tatsaechlich === null)).toBe(true);
  });

  it("liefert für die Kurve beide Stände je Tag bis zum letzten bekannten, höchstens bis zum Ende der Aufnahme", () => {
    expect(mit("2026-01-08").tage).toEqual([
      { datum: "2026-01-05", erwartet: 1_000_000, tatsaechlich: 1_000_000 },
      { datum: "2026-01-06", erwartet: 1_000_000, tatsaechlich: 1_000_000 },
      { datum: "2026-01-07", erwartet: 1_600_000, tatsaechlich: 1_000_000 },
      { datum: "2026-01-08", erwartet: 1_700_000, tatsaechlich: 1_100_000 },
    ]);
    const ganz = mit("2026-12-31");
    expect(ganz.tage).toHaveLength(91);
    expect([ganz.bis, ganz.bekanntBis, ganz.gruende?.bis]).toEqual(["2026-04-05", "2026-04-05", "2026-04-05"]);
  });
});
