import { describe, expect, it } from "vitest";
import { splitPrivateShare } from "./money.ts";
import {
  batteryDeduction,
  batteryIssue,
  batteryOffered,
  CAR_DRIVES,
  leasedVehicleDateIssues,
  privateUseMonth,
  privateUseMonths,
  privateUsePosting,
  suggestedPrivateUseRate,
} from "./private-use.ts";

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
    expect(suggestedPrivateUseRate("elektro", 4_500_000, "2030-12-31")).toBe(25);
    expect(suggestedPrivateUseRate("elektro", 4_500_000, "2031-01-01")).toBe(100);
    expect(suggestedPrivateUseRate("hybrid", 4_500_000, "2031-01-01")).toBe(100);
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

// Nachteilsausgleich (#3132): § 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG, BMF vom 05.11.2021 (BStBl I S. 2205) Rdnr. 7 bis 10
describe("Batterieabschlag", () => {
  const elektro2018 = { listPrice: 4_500_000, drive: "elektro" as const, rate: 100 as const, vat: true };

  it("BMF-Beispiel 1: 45.000 € abzüglich 25,4 kWh × 250 €, abgerundet 38.600 €, 386 € Entnahme; Umsatzsteuer vom vollen Listenpreis", () => {
    const month = privateUseMonth({ ...elektro2018, battery: { capacity: 25_400, firstRegistrationYear: 2018 } });
    expect(month).toEqual({ withdrawal: 38_600, vatBase: 36_000, vat: 6_840 });
    const lines = privateUsePosting(month, "SKR03");
    expect(lines).toEqual([
      { account: "1800", debit: 45_440, credit: 0, taxCode: null },
      { account: "8921", debit: 0, credit: 36_000, taxCode: "USt19" },
      { account: "8924", debit: 0, credit: 2_600, taxCode: null },
      { account: "1776", debit: 0, credit: 6_840, taxCode: "USt19" },
    ]);
    expect(balanced(lines)).toBe(true);
  });

  it("BMF-Beispiel 2: Höchstbetrag 7.500 € statt 45 kWh × 250 €, 1.016 € Entnahme", () => {
    const month = privateUseMonth({
      listPrice: 10_915_000,
      drive: "elektro",
      rate: 100,
      vat: true,
      battery: { capacity: 45_000, firstRegistrationYear: 2018 },
    });
    expect(month).toMatchObject({ withdrawal: 101_600, vatBase: 87_280 });
  });

  it("BMF-Beispiel 4: Abrunden erst nach dem Abschlag (31.640 € − 6.350 € = 25.290 €, abgerundet 25.200 €)", () => {
    const month = privateUseMonth({
      listPrice: 3_164_000,
      drive: "elektro",
      rate: 100,
      vat: false,
      battery: { capacity: 25_400, firstRegistrationYear: 2018 },
    });
    expect(month).toEqual({ withdrawal: 25_200, vatBase: 0, vat: 0 });
  });

  it("Gebrauchtwagen: das Jahr der Erstzulassung zählt, 2015 also 400 €/kWh, höchstens 9.000 €", () => {
    expect(batteryDeduction({ capacity: 20_000, firstRegistrationYear: 2015 })).toBe(800_000);
    expect(batteryDeduction({ capacity: 25_400, firstRegistrationYear: 2015 })).toBe(900_000);
    // 2018 angeschafft, 2015 erstmals zugelassen: 52.000 € − 9.000 € = 43.000 €
    expect(privateUseMonth({ ...elektro2018, listPrice: 5_200_000, battery: { capacity: 30_000, firstRegistrationYear: 2015 } }).withdrawal).toBe(43_000);
  });

  it("Tabelle: 2013 und früher wie 2013, je Jahr 50 €/kWh und 500 € weniger, 2022 50 €/kWh bis 5.500 €", () => {
    expect(batteryDeduction({ capacity: 10_000, firstRegistrationYear: 2011 })).toBe(500_000);
    expect(batteryDeduction({ capacity: 30_000, firstRegistrationYear: 2013 })).toBe(1_000_000);
    expect(batteryDeduction({ capacity: 10_000, firstRegistrationYear: 2020 })).toBe(150_000);
    expect(batteryDeduction({ capacity: 60_000, firstRegistrationYear: 2020 })).toBe(650_000);
    expect(batteryDeduction({ capacity: 77_000, firstRegistrationYear: 2022 })).toBe(385_000);
    expect(batteryDeduction({ capacity: 120_000, firstRegistrationYear: 2022 })).toBe(550_000);
  });

  it("ohne Kapazität rechnet Haben wie bisher (Batterie gemietet, Rdnr. 9)", () => {
    expect(privateUseMonth(elektro2018)).toEqual({ withdrawal: 45_000, vatBase: 36_000, vat: 6_840 });
  });

  it("nur mit 1 % für Elektroautos vor 2019 und Plug-in-Hybride vor 2023", () => {
    expect(batteryOffered("elektro", 100, "2018-03-15")).toBe(true);
    // Beispiel 2/1: Plug-in-Hybrid aus 2020, der die Bedingungen für die Hälfte nicht erfüllt
    expect(batteryOffered("hybrid", 100, "2020-06-01")).toBe(true);
    expect(batteryOffered("hybrid", 100, "2022-12-31")).toBe(true);
    expect(batteryOffered("elektro", 100, "2023-01-01")).toBe(false);
    expect(batteryOffered("verbrenner", 100, "2018-03-15")).toBe(false);
    expect(batteryOffered("hybrid", 50, "2020-06-01")).toBe(false);
    expect(batteryOffered("elektro", 25, "2020-06-01")).toBe(false);
    expect(batteryOffered("elektro", 100, "")).toBe(false);
  });

  it("lehnt einen Abschlag ab, wo er nicht gilt, und eine Erstzulassung nach der Anschaffung", () => {
    const battery = { capacity: 25_400, firstRegistrationYear: 2018 };
    expect(batteryIssue({ ...elektro2018, battery }, "2018-03-15")).toBeNull();
    expect(batteryIssue(elektro2018, "2026-03-15")).toBeNull();
    for (const [use, date] of [
      [{ ...elektro2018, battery, rate: 50 as const }, "2020-03-15"],
      [{ ...elektro2018, battery, drive: "verbrenner" as const }, "2018-03-15"],
      [{ ...elektro2018, battery }, "2023-02-01"],
    ] as const) {
      expect(batteryIssue(use, date)).toBe("Batterieabschlag nur mit 1 % für Elektroautos, angeschafft vor 2019, und Plug-in-Hybride, angeschafft vor 2023");
    }
    expect(batteryIssue({ ...elektro2018, battery: { capacity: 25_400, firstRegistrationYear: 2019 } }, "2018-12-20")).toBe(
      "Die Erstzulassung kann nicht nach der Anschaffung liegen",
    );
  });

  // § 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG gilt nur, „soweit die Nummern 2, 3 oder 4 nicht anzuwenden sind“: Ein reines
  // Elektroauto, angeschafft 2019 bis 2022, fällt immer unter Nr. 2 (2019 bis 2021 ohne Bedingung), Nr. 3 (keine
  // CO₂-Emission, Preisgrenze) oder Nr. 4 (2022, höchstens 50 g/km); BMF vom 05.11.2021 Rdnr. 7 und 11. Den Abschlag
  // bekommen ab 2019 nur Plug-in-Hybride, die die Bedingungen nicht erfüllen (Beispiel 2/1).
  it("Elektro ab 2019 bekommt immer einen Bruchteil, auch mit 1 % von Hand keinen Abschlag", () => {
    expect(batteryOffered("elektro", 100, "2018-12-31")).toBe(true);
    expect(batteryOffered("elektro", 100, "2019-01-01")).toBe(false);
    expect(batteryOffered("elektro", 100, "2020-06-01")).toBe(false);
    expect(batteryOffered("elektro", 100, "2022-12-31")).toBe(false);
    expect(batteryIssue({ ...elektro2018, battery: { capacity: 25_400, firstRegistrationYear: 2020 } }, "2020-06-01")).not.toBeNull();
  });

  it("der Plug-in-Hybrid heißt ohne „begünstigt“: Ob er es ist, zeigt der Satz", () => {
    expect(CAR_DRIVES.hybrid).toBe("Plug-in-Hybrid");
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
  const ok = { leaseStart: null, openingDate: null, leaseEnd: null };

  it("„In Haben ab“ leer oder ein Monatserster nach „Leasing ab“", () => {
    expect(leasedVehicleDateIssues(wagen)).toEqual(ok);
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-01", leaseEnd: "2025-01-31" })).toEqual(ok);
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2025-01-15" })).toEqual({ ...ok, openingDate: "„In Haben ab“ ist ein Monatserster." });
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "2023-05-01" })).toEqual({
      ...ok,
      openingDate: "„In Haben ab“ liegt nach „Leasing ab“; sonst lass das Feld leer.",
    });
  });

  it("jeder Tag bis Ende 2100 (#3804)", () => {
    const bis = "Wähle einen Tag bis zum 31.12.2100.";
    expect(leasedVehicleDateIssues({ leaseStart: "2100-05-01", openingDate: "2100-12-01", leaseEnd: "2100-12-31" })).toEqual(ok);
    expect(leasedVehicleDateIssues({ ...wagen, leaseStart: "9999-05-01" })).toEqual({ ...ok, leaseStart: bis });
    expect(leasedVehicleDateIssues({ ...wagen, openingDate: "9999-05-01" })).toEqual({ ...ok, openingDate: bis });
    expect(leasedVehicleDateIssues({ ...wagen, leaseEnd: "2101-01-01" })).toEqual({ ...ok, leaseEnd: bis });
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
