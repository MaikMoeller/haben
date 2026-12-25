import { describe, expect, it } from "vitest";
import { ordneVertraege, vertragEndetBald, vertragLaeuft, vertragssummen, vertragswert, type Vertragsbetrag } from "./vertraege.ts";

const vertrag = (betrag: number, recurrence: string): Vertragsbetrag => ({ betrag, recurrence });

describe("Verträge je Monat (#3887)", () => {
  it("Beispiel: dreimal Wartung und Hosting gegen Software und Versicherung", () => {
    const wartung = vertrag(89_00, "P1M");
    expect(vertragssummen([wartung, wartung, wartung, vertrag(240_00, "P1Y")], [vertrag(49_00, "P1M"), vertrag(360_00, "P1Y")])).toEqual({
      einnahmen: { monat: 287_00, jahr: 3_444_00 },
      ausgaben: { monat: 79_00, jahr: 948_00 },
      differenz: { monat: 208_00, jahr: 2_496_00 },
    });
  });

  it.each([
    // Wochen: 52 im Jahr
    ["P1W", 120_00, 520_00, 6_240_00],
    ["P2W", 120_00, 260_00, 3_120_00],
    ["P4W", 120_00, 130_00, 1_560_00],
    ["P1M", 120_00, 120_00, 1_440_00],
    ["P2M", 120_00, 60_00, 720_00],
    ["P3M", 120_00, 40_00, 480_00],
    ["P6M", 120_00, 20_00, 240_00],
    ["P1Y", 120_00, 10_00, 120_00],
    // „alle … Monate“ und „alle … Jahre“ gibt es nur an wiederkehrenden Rechnungen
    ["P5M", 120_00, 24_00, 288_00],
    ["P18M", 180_00, 10_00, 120_00],
    ["P2Y", 240_00, 10_00, 120_00],
    ["P10Y", 1_200_00, 10_00, 120_00],
  ])("rechnet %s auf Monat und Jahr um", (recurrence, betrag, monat, jahr) => {
    expect(vertragswert([vertrag(betrag, recurrence)])).toEqual({ monat, jahr });
  });

  it("rundet erst die Summe: drei Verträge zu je 33,33… Cent sind ein Euro", () => {
    const jaehrlich = vertrag(4_00, "P1Y");
    expect(vertragswert([jaehrlich])).toEqual({ monat: 33, jahr: 4_00 });
    expect(vertragswert([jaehrlich, jaehrlich, jaehrlich])).toEqual({ monat: 1_00, jahr: 12_00 });
  });

  it("rechnet Wochen und Monate gemeinsam genau, auch mit krummen Intervallen", () => {
    // 10 × 52 ÷ 12 = 43,33… und 10 ÷ 7 = 1,428… und 10 ÷ 3 = 3,33…: zusammen 48,095…
    expect(vertragswert([vertrag(10, "P1W"), vertrag(10, "P7M"), vertrag(10, "P3M")]).monat).toBe(48);
  });

  it("rundet halbe Cent von null weg, auch bei einer laufenden Gutschrift", () => {
    expect(vertragswert([vertrag(5, "P2M")]).monat).toBe(3);
    expect(vertragswert([vertrag(-5, "P2M")]).monat).toBe(-3);
  });

  it("nimmt den Jahreswert aus den genauen Beträgen, nicht aus dem gerundeten Monat", () => {
    expect(vertragswert([vertrag(100_00, "P1Y")])).toEqual({ monat: 8_33, jahr: 100_00 });
  });

  it("die Differenz geht mit den gezeigten Summen auf", () => {
    // Genau wären es 0,33… Cent Differenz, gezeigt stehen 1 und 0 Cent
    const { einnahmen, ausgaben, differenz } = vertragssummen([vertrag(2, "P3M")], [vertrag(1, "P3M")]);
    expect([einnahmen.monat, ausgaben.monat, differenz.monat]).toEqual([1, 0, 1]);
  });

  it("ohne Verträge ist alles null", () => {
    const null_ = { monat: 0, jahr: 0 };
    expect(vertragssummen([], [])).toEqual({ einnahmen: null_, ausgaben: null_, differenz: null_ });
  });
});

describe("Laufende und bald endende Verträge (#3887)", () => {
  const heute = "2026-12-24";

  it.each([
    ["ohne Ende", "2027-01-01", null, true],
    ["mit einem Termin vor dem Ende", "2027-01-01", "2027-01-31", true],
    ["am letzten Tag mit Termin heute", "2026-12-24", "2026-12-24", true],
    ["Ende gestern, der letzte Termin ist noch nicht nachgeholt", "2026-12-01", "2026-12-23", false],
    ["kein Termin mehr bis zum Ende", "2027-01-01", "2026-12-31", false],
  ])("%s", (_, nextDate, endDate, laeuft) => {
    expect(vertragLaeuft({ nextDate, endDate }, heute)).toBe(laeuft);
  });

  it("bald endet, was in höchstens 90 Tagen endet", () => {
    expect(vertragEndetBald("2027-03-24", heute)).toBe(true);
    expect(vertragEndetBald("2027-03-25", heute)).toBe(false);
    expect(vertragEndetBald(null, heute)).toBe(false);
  });

  it("bald endende stehen oben, das nächste Ende zuerst; danach zählt der Betrag, dann der Name", () => {
    const zeile = (name: string, monat: number, endDate: string | null = null) => ({ name, monat, endDate });
    const liste = [
      zeile("Ölwartung", 50_00),
      zeile("Hosting", 20_00),
      zeile("Endet im März", 1_00, "2027-03-01"),
      zeile("Wartung", 89_00, "2027-12-31"),
      zeile("Backup", 50_00),
      zeile("Endet im Januar", 2_00, "2027-01-31"),
    ];
    expect(ordneVertraege(liste, heute).map((v) => v.name)).toEqual(["Endet im Januar", "Endet im März", "Wartung", "Backup", "Ölwartung", "Hosting"]);
  });
});
