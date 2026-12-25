import { describe, expect, it } from "vitest";
import { ASSET_KINDS } from "./afa.ts";
import { AFA_NR_COMPUTER, AFA_TABELLE } from "./afa-tabelle.ts";

/* Amtliche AfA-Tabelle AV (#2162): BMF-Schreiben vom 15.12.2000, BStBl I 2000, 1532 */

/** Nutzungsdauer in Jahren mit ihren Positionen, ausgelesen aus dem Text des PDF beim Bundesfinanzministerium, nicht aus dem Code */
const AMTLICH: [number, string][] = [
  [3, "6.14.3.2"],
  [4, "7.5.1"],
  [5, "4.3.3 5.10.2 6.7 6.9 6.13.2.2 7.2.11 7.4.2 7.4.4 7.4.5 7.5.4"],
  [6, "4.2.1 4.2.8.2 5.19 6.3 6.8 6.12 6.13.3 6.14.7 7.1 7.5.3"],
  [7, "4.2.2 5.4 5.8 5.15.2 6.14.3.1 6.14.4 6.14.10 6.14.12 7.2.3 7.2.5 7.2.9 7.4.1"],
  [
    8,
    "3.3.2 3.3.5.1 3.7 4.2.5 4.2.9 4.3.4 4.5 5.3.2 5.7.2 5.14.2 5.17.2 5.18.2 5.25 5.26 6.2 6.4 6.13.2.1 6.14.1 6.14.2 6.14.6 6.14.9.1 6.14.11 6.14.13 6.14.14 6.17 6.19.4.1 7.2.1 7.2.4 7.3 7.4.3 7.5.2 7.9",
  ],
  [9, "3.8 3.9 4.2.3 4.2.7 5.9.2 5.16 6.11 6.14.5 6.14.8 7.2.6 7.2.7 7.10 7.11"],
  [10, "3.1.3 3.1.4 3.1.7 3.2 3.3.3 3.3.4 3.6 3.10.4 4.2.8.1 5.5 5.12 5.15.1 5.22 6.6 6.13.1 6.13.5 6.16 6.18 6.19.7 7.2.2 7.2.8 7.2.10 7.6 7.7 7.12"],
  [11, "3.1.12 3.4.4.2 3.10.6 4.2.6 5.13 6.5 6.10 6.13.4 6.19.6"],
  [12, "3.1.10 3.1.11 3.1.13 3.3.5.2 4.2.4 4.2.10 5.24"],
  [13, "5.1 5.2 5.10.1 5.18.1 5.20 5.21 5.23 5.27 6.15 7.8"],
  [14, "3.1.8 3.4.1 3.4.3.2 3.10.2 3.10.5 5.11 5.14.1 6.1 6.14.9.2 6.19.1"],
  [15, "3.1.1 3.1.9 3.1.14 3.4.2.2 3.4.4.1 3.5 5.7.1 5.17.1 6.19.4.2 6.19.5"],
  [16, "3.1.5 5.3.1 5.6 5.9.1"],
  [18, "3.3.1"],
  [19, "3.1.2 4.3.2"],
  [20, "3.1.6 3.10.1 3.10.7 4.4.1 4.4.3"],
  [21, "3.4.3.1 4.3.1"],
  [23, "6.19.2"],
  [25, "3.10.3 4.1 6.19.3"],
  [30, "4.4.2"],
  [33, "3.4.2.1"],
];

const jahre = (nr: string) => AFA_TABELLE.find((e) => e.nr === nr)?.jahre;

describe("AfA-Tabelle für die allgemein verwendbaren Anlagegüter", () => {
  it("jede Position trägt die Jahre des amtlichen PDF", () => {
    const soll = AMTLICH.flatMap(([jahre, nummern]) => nummern.split(" ").map((nr) => [nr, jahre] as const));
    expect(soll).toHaveLength(170);
    expect(Object.fromEntries(AFA_TABELLE.map((e) => [e.nr, e.jahre]))).toEqual(Object.fromEntries(soll));
  });

  it("enthält alle 170 Positionen der Abschnitte 3 bis 7, jede einmal und in der Folge der Tabelle", () => {
    const nummern = AFA_TABELLE.map((e) => e.nr);
    expect(nummern).toHaveLength(170);
    expect(new Set(nummern).size).toBe(170);
    expect([...nummern].sort((a, b) => a.localeCompare(b, "de", { numeric: true }))).toEqual(nummern);
  });

  it("nennt keine unbeweglichen Wirtschaftsgüter: Abschnitte 1 und 2 der Tabelle fehlen", () => {
    expect(AFA_TABELLE.filter((e) => /^[12]\./.test(e.nr))).toEqual([]);
  });

  it("die Vorschläge je Art für Fahrzeug und Büromöbel stehen so in der Tabelle, der für Computer ist kürzer", () => {
    expect(ASSET_KINDS.kfz.usefulLifeYears).toBe(jahre("4.2.1"));
    expect(ASSET_KINDS.buero.usefulLifeYears).toBe(jahre("6.15"));
    expect(ASSET_KINDS.edv.usefulLifeYears).toBe(1);
    expect(jahre(AFA_NR_COMPUTER)).toBe(3);
  });
});
