import { describe, expect, it } from "vitest";
import { cashBookContraAccounts, cashBookTotals, cashBookTotalsByLabel, cashBookEvidence, takesCashFiles } from "./cash-book.ts";

describe("Kassenbuch als Bericht (#3363)", () => {
  it("summiert Einnahmen und Ausgaben getrennt, beide ohne Vorzeichen", () => {
    expect(cashBookTotals([{ amount: 119_000 }, { amount: -4_500 }, { amount: 100 }])).toEqual({ income: 119_100, expense: 4_500 });
    expect(cashBookTotals([])).toEqual({ income: 0, expense: 0 });
  });

  it("summiert je Art in der Reihenfolge des Kassenbuchs, der Storno auf der Seite seiner Gegenzeile", () => {
    const entries = [
      { label: "Privatentnahme", amount: -2_500 },
      { label: "Bareinnahme", amount: 10_700 },
      { label: "Privatentnahme", amount: 2_500 },
    ];
    expect(cashBookTotalsByLabel(entries)).toEqual([
      { label: "Privatentnahme", income: 2_500, expense: 2_500 },
      { label: "Bareinnahme", income: 10_700, expense: 0 },
    ]);
  });
});

describe("Gegenkonto einer Kassenzeile (#3363)", () => {
  const line = (account: string, debit: number, credit: number) => ({ account, debit, credit });

  it("Beleg: Aufwandskonten ohne Vorsteuer, im Storno dieselben", () => {
    const skr03 = [line("4930", 2_000, 0), line("4650", 1_000, 0), line("1576", 380, 0), line("1571", 70, 0), line("1000", 0, 3_450)];
    expect(cashBookContraAccounts("SKR03", skr03)).toEqual(["4650", "4930"]);
    expect(
      cashBookContraAccounts(
        "SKR03",
        skr03.map((l) => line(l.account, l.credit, l.debit)),
      ),
    ).toEqual(["4650", "4930"]);
    expect(cashBookContraAccounts("SKR04", [line("6815", 2_000, 0), line("1406", 380, 0), line("1600", 0, 2_380)])).toEqual(["6815"]);
  });

  it("Bareinnahme auf eine Rechnung mit Skonto: die Forderung, nicht Skonto oder Umbuchung der Steuer", () => {
    const lines = [line("1000", 11_662, 0), line("8736", 200, 0), line("1776", 38, 0), line("1400", 0, 11_900), line("1766", 1_900, 0), line("1776", 0, 1_900)];
    expect(cashBookContraAccounts("SKR03", lines)).toEqual(["1400"]);
  });

  it("behält das Steuerkonto, wenn die Zeile keine Umsatzsteuer nennt", () => {
    const lines = [line("1000", 11_900, 0), line("8400", 0, 10_000), line("1776", 0, 1_900)];
    expect(cashBookContraAccounts("SKR03", lines)).toEqual(["8400"]);
    expect(cashBookContraAccounts("SKR03", lines, true)).toEqual(["1776", "8400"]);
  });

  it("nur gegen ein Steuerkonto gebucht: dieses Konto; ohne Buchung keines", () => {
    expect(cashBookContraAccounts("SKR03", [line("1588", 500, 0), line("1000", 0, 500)])).toEqual(["1588"]);
    expect(cashBookContraAccounts("SKR03", [])).toEqual([]);
  });
});

describe("Beleg zur Kassenzeile (#3377)", () => {
  const zeile = { kind: "einlage", reversesId: null, reversed: false };

  it.each(["einlage", "entnahme", "abhebung", "einzahlung"])("%s nimmt Belege, storniert und als Gegenzeile nicht", (kind) => {
    expect(takesCashFiles({ ...zeile, kind })).toBe(true);
    expect(takesCashFiles({ ...zeile, kind, reversed: true })).toBe(false);
    expect(takesCashFiles({ ...zeile, kind, reversesId: "z-1" })).toBe(false);
  });

  it.each(["beleg", "rechnung", "einnahme", "import"])("%s nimmt keine", (kind) => {
    expect(takesCashFiles({ ...zeile, kind })).toBe(false);
  });

  it("sagt nur „nein“, wo sich ein Beleg anhängen lässt", () => {
    expect(cashBookEvidence({ takesFiles: true, hasEvidence: false })).toBe(false);
    expect(cashBookEvidence({ takesFiles: true, hasEvidence: true })).toBe(true);
    expect(cashBookEvidence({ takesFiles: false, hasEvidence: true })).toBe(true);
    expect(cashBookEvidence({ takesFiles: false, hasEvidence: false })).toBeNull();
  });
});
