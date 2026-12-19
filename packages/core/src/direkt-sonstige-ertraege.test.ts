import { describe, expect, it } from "vitest";
import { direktKategorienFuer, kategorieFehler, kategoriePosting, kategorieText } from "./direkt-kategorie.ts";
import { euerZuordnung } from "./journal-euer.ts";
import { ACCOUNTS } from "./kontenplan.ts";

/* Sonstige betriebliche Erträge mit Umsatzsteuer unter „Direkt buchen“ (#2347). Alle Beträge sind erfunden. */

const angabe = (steuersatz: 1900 | 700 | 0) => ({ kategorie: "sonstigeErtraege" as const, steuersatz });

describe("sonstige betriebliche Erträge", () => {
  it("stehen als Einnahme zur Wahl", () => {
    expect(direktKategorienFuer()).toContainEqual({ value: "sonstigeErtraege", label: "Sonstige betriebliche Erträge", art: "einnahme" });
    expect(kategorieText(angabe(700))).toBe("Sonstige betriebliche Erträge 7 %");
  });

  it.each([
    ["SKR03", 1900, "8603", "1776", 119_00, 19_00],
    ["SKR03", 700, "8603", "1771", 107_00, 7_00],
    ["SKR04", 1900, "4830", "3806", 119_00, 19_00],
    ["SKR04", 700, "4830", "3801", 107_00, 7_00],
  ] as const)("%s, %i: Bank an Ertrag und Umsatzsteuer, Erstattung umgekehrt", (kr, satz, ertrag, ust, brutto, steuer) => {
    const zeilen = (betrag: number) => kategoriePosting(angabe(satz), betrag, kr).map((l) => [l.account, l.debit, l.credit]);
    const bank = ACCOUNTS[kr].bank;
    expect(zeilen(brutto)).toEqual([
      [bank, brutto, 0],
      [ertrag, 0, brutto - steuer],
      [ust, 0, steuer],
    ]);
    expect(zeilen(-brutto)).toEqual([
      [bank, 0, brutto],
      [ertrag, brutto - steuer, 0],
      [ust, steuer, 0],
    ]);
  });

  it("gehen weder als Kleinunternehmer noch ohne Steuersatz", () => {
    expect(kategorieFehler(angabe(0), true)).toContain("Kleinunternehmer");
    expect(kategorieFehler(angabe(1900), true)).toContain("Kleinunternehmer");
    expect(kategorieFehler(angabe(0), false)).not.toBeNull();
    expect(kategorieFehler(angabe(1900), false)).toBeNull();
  });

  it.each(["SKR03", "SKR04"] as const)("%s: in der EÜR nur mit dieser Herkunft steuerpflichtige Einnahme", (kr) => {
    const konto = ACCOUNTS[kr].sonstigeErtraege;
    expect(euerZuordnung(kr, konto, "sonstigeErtraege")).toBe("einnahmenSteuerpflichtig");
    expect(euerZuordnung(kr, konto)).toBeNull();
    expect(euerZuordnung(kr, konto, "kartenCashback")).toBe("einnahmenSteuerfrei");
  });
});
