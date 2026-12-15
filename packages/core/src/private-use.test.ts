import { describe, expect, it } from "vitest";
import { splitPrivateShare } from "./money.ts";
import { leasedVehicleDateIssues, privateUseMonth, privateUseMonths, privateUsePosting, suggestedPrivateUseRate } from "./private-use.ts";

const balanced = (lines: { debit: number; credit: number }[]) => lines.reduce((s, l) => s + l.debit, 0) === lines.reduce((s, l) => s + l.credit, 0);

describe("Kfz-Privatnutzung", () => {
  it("Verbrenner: 1 % vom abgerundeten Listenpreis, USt auf 80 %", () => {
    const month = privateUseMonth({ listPrice: 4_589_990, drive: "verbrenner", rate: 100, vat: true });
    expect(month).toEqual({ withdrawal: 45_800, vatBase: 36_640, vat: 6_962 });
    const lines = privateUsePosting(month, "SKR03");
    expect(lines).toEqual([
      { account: "1800", debit: 52_762, credit: 0, taxCode: null },
      { account: "8921", debit: 0, credit: 36_640, taxCode: "USt19" },
      { account: "8924", debit: 0, credit: 9_160, taxCode: null },
      { account: "1776", debit: 0, credit: 6_962, taxCode: "USt19" },
    ]);
    expect(balanced(lines)).toBe(true);
  });

  it("Elektro: 0,25 % für die Einkommensteuer, Umsatzsteuer trotzdem vom vollen Listenpreis", () => {
    // Ein Viertel von 58.990 € sind 14.747,50 €, abgerundet 14.700 €, davon 1 %; nicht 0,25 % von 58.900 € (147,25 €)
    const month = privateUseMonth({ listPrice: 5_899_000, drive: "elektro", rate: 25, vat: true });
    expect(month).toEqual({ withdrawal: 14_700, vatBase: 47_120, vat: 8_953 });
    const lines = privateUsePosting(month, "SKR04");
    expect(lines.map((l) => [l.account, l.taxCode])).toEqual([
      ["2100", null],
      ["4645", null],
      ["3806", "USt19"],
    ]);
    expect(balanced(lines)).toBe(true);
  });

  it("Bruchteil vor dem Abrunden auf volle 100 € (BMF vom 05.11.2021, Rdnr. 12, Beispiel 5)", () => {
    // Hälfte von 35.326 € sind 17.663 €, abgerundet 17.600 €, davon 1 %; die Umsatzsteuer bleibt beim vollen Listenpreis
    expect(privateUseMonth({ listPrice: 3_532_600, drive: "elektro", rate: 50, vat: true })).toMatchObject({ withdrawal: 17_600, vatBase: 28_240 });
  });

  it("ohne Umsatzsteuer", () => {
    expect(privateUseMonth({ listPrice: 5_000_000, drive: "elektro", rate: 25, vat: false })).toEqual({ withdrawal: 12_500, vatBase: 0, vat: 0 });
  });

  it("Satzvorschlag nach Antrieb, Preisgrenze und Anschaffung", () => {
    expect(suggestedPrivateUseRate("verbrenner", 3_000_000, "2025-01-01")).toBe(100);
    expect(suggestedPrivateUseRate("hybrid", 5_000_000, "2025-01-01")).toBe(50);
    expect(suggestedPrivateUseRate("elektro", 6_500_000, "2023-05-01")).toBe(50);
    expect(suggestedPrivateUseRate("elektro", 6_500_000, "2024-05-01")).toBe(25);
    expect(suggestedPrivateUseRate("elektro", 9_000_000, "2025-08-01")).toBe(25);
  });

  describe("Fahrrad und E-Bike (#530): Umsatzsteuer ohne Entnahme", () => {
    // Beispiel aus #530: Preisempfehlung 4.080 €, abgerundet 4.000 €, 1 % sind 40 € im Monat
    const bike = { vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: true } as const;

    it("keine Entnahme, Umsatzsteuer auf 1 % abzüglich 20 %, ohne Abschlag auf 1 %", () => {
      expect(privateUseMonth(bike)).toEqual({ withdrawal: 0, vatBase: 3_200, vat: 608 });
      expect(privateUseMonth({ ...bike, withCostDeduction: false })).toEqual({ withdrawal: 0, vatBase: 4_000, vat: 760 });
      expect(privateUseMonth({ ...bike, vat: false })).toEqual({ withdrawal: 0, vatBase: 0, vat: 0 });
    });

    it.each([
      ["SKR03", "1800", "1776"],
      ["SKR04", "2100", "3806"],
    ] as const)("%s: nur Privatentnahmen an Umsatzsteuer", (kontenrahmen, privat, ust) => {
      expect(privateUsePosting(privateUseMonth(bike), kontenrahmen)).toEqual([
        { account: privat, debit: 608, credit: 0, taxCode: null },
        { account: ust, debit: 0, credit: 608, taxCode: "USt19" },
      ]);
      expect(privateUsePosting(privateUseMonth({ ...bike, vat: false }), kontenrahmen)).toEqual([]);
    });
  });

  it("Monate ab Anschaffung bzw. Übernahme bis zum Abgang", () => {
    expect(privateUseMonths({ acquisitionDate: "2026-03-20" }, 2026)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(privateUseMonths({ acquisitionDate: "2023-03-20", openingDate: "2026-01-01", disposalDate: "2026-05-02" }, 2026)).toEqual([1, 2, 3, 4, 5]);
    expect(privateUseMonths({ acquisitionDate: "2023-03-20", openingDate: "2026-01-01" }, 2025)).toEqual([]);
  });
});

describe("splitPrivateShare", () => {
  it("teilt nach Prozent", () => {
    expect(splitPrivateShare(4_999, 20)).toEqual({ business: 3_999, private: 1_000 });
    expect(splitPrivateShare(-1_000, 25)).toEqual({ business: -750, private: -250 });
  });
});

describe("leasedVehicleDateIssues (#3085, Review #3143)", () => {
  const wagen = { leaseStart: "2023-05-15", openingDate: null, leaseEnd: null };
  const ok = { openingDate: null, leaseEnd: null };

  it("„In Haben ab“ leer oder ein Monatserster nach „Leasing ab“", () => {
    expect(leasedVehicleDateIssues(wagen)).toEqual(ok);
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-01", leaseEnd: "2025-01-31" })).toEqual(ok);
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-15" })).toEqual({ ...ok, openingDate: "„In Haben ab“ ist ein Monatserster." });
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2023-05-01" })).toEqual({
      ...ok,
      openingDate: "„In Haben ab“ liegt nach „Leasing ab“; sonst lass das Feld leer.",
    });
  });

  it("Ende vor dem Beginn, sonst vor einem gültigen „In Haben ab“; ohne Beginn (leeres Formular) nur das zweite", () => {
    expect(leasedVehicleDateIssues({ ...wagen, leaseEnd: "2023-04-30" })).toEqual({ ...ok, leaseEnd: "Das Ende liegt vor dem Beginn." });
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-01", leaseEnd: "2024-12-31" })).toEqual({
      ...ok,
      leaseEnd: "Das Ende liegt vor „In Haben ab“.",
    });
    // Ist „In Haben ab“ selbst falsch, meldet nur dieses Feld; das Ende richtet sich erst nach einem gültigen Wert
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-15", leaseEnd: "2025-01-10" })).toEqual({
      ...ok,
      openingDate: "„In Haben ab“ ist ein Monatserster.",
    });
    expect(leasedVehicleDateIssues({ leaseStart: "", openingDate: "2025-01-01", leaseEnd: "2024-12-31" })).toEqual({
      ...ok,
      leaseEnd: "Das Ende liegt vor „In Haben ab“.",
    });
  });
});
