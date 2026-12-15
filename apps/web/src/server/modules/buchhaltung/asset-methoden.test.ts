import { describe, expect, it } from "vitest";
import { privateUseRateIssues } from "./asset-methoden.ts";

describe("Satz der Kfz-Privatnutzung (§ 6 Abs. 1 Nr. 4 Satz 2 EStG)", () => {
  it.each([
    ["2018-12-31", 4_000_000, 25, "1 %"],
    ["2018-12-31", 4_000_000, 50, "1 %"],
    ["2019-01-01", 6_000_001, 100, "0,5 %"],
    ["2023-12-31", 6_000_001, 25, "0,5 %"],
    ["2024-01-01", 7_000_000, 100, "0,25 %"],
    ["2025-06-30", 7_000_001, 25, "0,5 %"],
    ["2025-07-01", 10_000_000, 50, "0,25 %"],
    ["2025-07-01", 10_000_001, 25, "0,5 %"],
    ["2030-12-31", 7_000_000, 100, "0,25 %"],
  ] as const)("Elektroauto vom %s, Listenpreis %i Cent, %i Basispunkte abgelehnt, zulässig sind %s", (acquisitionDate, listPrice, rate, richtig) => {
    const privateUse = { listPrice, drive: "elektro" as const, rate, vat: true };
    expect(privateUseRateIssues({ acquisitionDate, openingDate: null, disposalDate: null, privateUse })).toEqual([
      `Für dieses Elektroauto gilt ein Satz von ${richtig} je Monat`,
    ]);
  });

  it.each([
    ["2019-12-30", "2020-01-02"],
    ["2020-01-02", "2019-12-30"],
  ])("kein Halbansatz für 2019, wenn erst 2020 geliefert oder erfasst wurde (Lieferung %s, Buchung %s)", (delivery, acquisitionDate) => {
    const privateUse = { listPrice: 6_000_000, drive: "elektro" as const, rate: 50 as const, vat: true };
    expect(privateUseRateIssues({ acquisitionDate, openingDate: null, disposalDate: null, privateUse }, delivery)).toEqual([
      "Für dieses Elektroauto gilt ein Satz von 0,25 % je Monat",
    ]);
  });

  it.each([
    ["elektro", "2018-12-31", 100],
    ["elektro", "2023-12-31", 50],
    ["elektro", "2024-01-01", 25],
    ["elektro", "2030-12-31", 25],
    ["elektro", "2031-01-01", 100],
    ["hybrid", "2024-01-01", 100],
    ["hybrid", "2024-01-01", 50],
    ["verbrenner", "2024-01-01", 100],
  ] as const)("Privatnutzung für %s vom %s mit %i Basispunkten bleibt möglich", (drive, acquisitionDate, rate) => {
    const privateUse = { listPrice: 7_000_000, drive, rate, vat: true };
    expect(privateUseRateIssues({ acquisitionDate, openingDate: null, disposalDate: null, privateUse })).toEqual([]);
  });

  it("ignoriert Fahrräder und E-Bikes", () => {
    const privateUse = { vehicle: "fahrrad" as const, listPrice: 300_000, vat: true, withCostDeduction: true };
    expect(privateUseRateIssues({ acquisitionDate: "2024-01-01", openingDate: null, disposalDate: null, privateUse })).toEqual([]);
  });
});
