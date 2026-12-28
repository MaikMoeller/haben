import { describe, expect, it } from "vitest";
import type { PostingLine } from "./posting.ts";
import {
  acquisitionInMonths,
  additionsInMonths,
  depreciationInMonths,
  tripLogPrivateUse,
  type TripLogPrivateUseInput,
  tripLogPrivateUsePosting,
} from "./trip-log-private-use.ts";

const JAHR = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const Q1 = [1, 2, 3];

/** Kombi, angeschafft am 10.01.2026 für 36.000 € netto, Nutzungsdauer sechs Jahre */
const kombi = { acquisitionDate: "2026-01-10", openingDate: null, disposalDate: null, usefulLifeMonths: 72, cost: 3_600_000 };

const ohneKosten = { runningWithVat: 0, runningWithoutVat: 0, leasingWithVat: 0, leasingWithoutVat: 0 };

const eingabe = (neu: Partial<TripLogPrivateUseInput> = {}): TripLogPrivateUseInput => ({
  costs: { ...ohneKosten, runningWithVat: 400_000, runningWithoutVat: 100_000 },
  depreciation: 600_000,
  acquisition: 720_000,
  costShare: 10_000,
  km: { business: 8_000, total: 10_000 },
  ...neu,
});

const saldo = (lines: readonly PostingLine[]) => lines.reduce((s, l) => s + l.debit - l.credit, 0);

describe("Privatanteil nach dem Fahrtenbuch (§ 6 Abs. 1 Nr. 4 Satz 3 EStG, UStAE 15.23 Abs. 5)", () => {
  it("Verbrenner mit 20 % privat: Beispiel aus #1092", () => {
    expect(tripLogPrivateUse(eingabe())).toEqual({ withdrawal: 220_000, vatBase: 224_000, vat: 42_560 });
  });

  it("Elektro zu einem Viertel: AfA und Leasingraten gekürzt, laufende Kosten und Umsatzsteuer nicht", () => {
    const costs = { runningWithVat: 100_000, runningWithoutVat: 50_000, leasingWithVat: 400_000, leasingWithoutVat: 0 };
    // Entnahme: (1.500 € + (6.000 € + 4.000 €) / 4) × 20 % = 800 €; Bemessung: (1.000 € + 4.000 € + 7.200 €) × 20 % = 2.440 €
    expect(tripLogPrivateUse(eingabe({ costs, costShare: 2_500 }))).toEqual({ withdrawal: 80_000, vatBase: 244_000, vat: 46_360 });
  });

  it("kürzt auch Leasingraten ohne Vorsteuer", () => {
    const costs = { ...ohneKosten, runningWithVat: 100_000, leasingWithoutVat: 400_000 };
    // (1.000 € + 4.000 € ÷ 4) × 20 % = 400 €
    const use = tripLogPrivateUse(eingabe({ costs, depreciation: 0, acquisition: 0, costShare: 2_500 }));
    expect(use).toEqual({ withdrawal: 40_000, vatBase: 20_000, vat: 3_800 });
  });

  it("ohne Vorsteuerabzug beim Kauf zählen für die Umsatzsteuer nur die laufenden Kosten mit Vorsteuer", () => {
    expect(tripLogPrivateUse(eingabe({ acquisition: 0 }))).toEqual({ withdrawal: 220_000, vatBase: 80_000, vat: 15_200 });
  });

  it("ohne Kosten mit Vorsteuer, etwa als Kleinunternehmer, fällt keine Umsatzsteuer an", () => {
    const costs = { ...ohneKosten, runningWithoutVat: 500_000 };
    expect(tripLogPrivateUse(eingabe({ costs, acquisition: 0 }))).toEqual({ withdrawal: 220_000, vatBase: 0, vat: 0 });
  });

  it("rechnet aus den Kilometern, nicht aus dem gerundeten Anteil", () => {
    // Ein Drittel privat von 3.000 €: 33,33 % wären 999,90 €
    const costs = { ...ohneKosten, runningWithVat: 300_000 };
    expect(tripLogPrivateUse(eingabe({ costs, depreciation: 0, acquisition: 0, km: { business: 200, total: 300 } })).withdrawal).toBe(100_000);
  });

  it("ohne private Kilometer ist nichts zu buchen", () => {
    expect(tripLogPrivateUse(eingabe({ km: { business: 500, total: 500 } }))).toEqual({ withdrawal: 0, vatBase: 0, vat: 0 });
  });
});

describe("AfA eines Zeitraums", () => {
  it("verteilt das Jahr auf seine Monate, zusammen genau der Jahresbetrag", () => {
    const monate = JAHR.map((m) => depreciationInMonths(kombi, 2027, 100_000, [m]));
    expect(monate.reduce((s, m) => s + m, 0)).toBe(100_000);
    expect(depreciationInMonths(kombi, 2027, 600_000, Q1)).toBe(150_000);
  });

  it("zählt erst ab der Anschaffung und bis zum Abgang", () => {
    const juli = { ...kombi, acquisitionDate: "2026-07-20" };
    expect(depreciationInMonths(juli, 2026, 300_000, Q1)).toBe(0);
    expect(depreciationInMonths(juli, 2026, 300_000, [7, 8, 9])).toBe(150_000);
    expect(depreciationInMonths({ ...kombi, disposalDate: "2027-02-10" }, 2027, 100_000, Q1)).toBe(100_000);
  });

  it("zählt bei einer übernommenen Anlage ab „In Haben ab“", () => {
    expect(depreciationInMonths({ ...kombi, openingDate: "2027-07-01" }, 2027, 300_000, [4, 5, 6])).toBe(0);
    expect(depreciationInMonths({ ...kombi, openingDate: "2027-07-01" }, 2027, 300_000, [7, 8, 9])).toBe(150_000);
  });

  it("endet mit der Nutzungsdauer", () => {
    const juli = { ...kombi, acquisitionDate: "2026-07-01" };
    // Sechs Jahre ab Juli 2026: 2032 bleiben Januar bis Juni
    expect(depreciationInMonths(juli, 2032, 300_000, [4, 5, 6])).toBe(150_000);
    expect(depreciationInMonths(juli, 2032, 300_000, [7, 8, 9])).toBe(0);
  });

  it("verteilt einen Rest nach der Nutzungsdauer auf das ganze Jahr", () => {
    expect(depreciationInMonths({ ...kombi, usefulLifeMonths: 12, openingDate: "2027-01-01" }, 2027, 120_000, Q1)).toBe(30_000);
  });
});

describe("Anschaffungskosten über den Berichtigungszeitraum (§ 10 Abs. 4 Satz 1 Nr. 2 UStG, UStAE 15a.3)", () => {
  it("ein Jahr von fünf", () => {
    expect(acquisitionInMonths(kombi, 2026, JAHR)).toBe(720_000);
    expect(acquisitionInMonths(kombi, 2026, Q1)).toBe(180_000);
  });

  it("beginnt nach § 45 UStDV im Monat der Anschaffung oder im nächsten", () => {
    // Fünf Jahre ab dem 16.01. enden am 15.01.: Der letzte Januar bleibt unberücksichtigt, der erste zählt
    const am = (tag: string) => acquisitionInMonths({ ...kombi, acquisitionDate: `2026-01-${tag}` }, 2026, [1]);
    expect([am("01"), am("16"), am("17"), am("31")]).toEqual([60_000, 60_000, 0, 0]);
  });

  it("nach fünf Jahren zählt nichts mehr", () => {
    expect(acquisitionInMonths(kombi, 2030, JAHR)).toBe(720_000);
    expect(acquisitionInMonths(kombi, 2031, JAHR)).toBe(0);
    // Ab dem 20.01.2026 läuft der Zeitraum von Februar 2026 bis Januar 2031 (UStAE 15a.3 Abs. 6, Beispiel 2)
    expect(acquisitionInMonths({ ...kombi, acquisitionDate: "2026-01-20" }, 2031, JAHR)).toBe(60_000);
  });

  it("alle Monate ergeben zusammen die Anschaffungskosten", () => {
    const car = { ...kombi, cost: 1_234_567 };
    const summe = [2026, 2027, 2028, 2029, 2030].flatMap((year) => JAHR.map((m) => acquisitionInMonths(car, year, [m]))).reduce((s, m) => s + m, 0);
    expect(summe).toBe(1_234_567);
  });

  it("eine kürzere Nutzungsdauer verkürzt ihn, unter 500 € zählt der Kauf sofort", () => {
    expect(acquisitionInMonths({ ...kombi, usefulLifeMonths: 24 }, 2026, JAHR)).toBe(1_800_000);
    expect(acquisitionInMonths({ ...kombi, cost: 49_999 }, 2026, JAHR)).toBe(49_999);
    // Auch bei einem Kauf nach dem 16.: Verteilt wird erst ab 500 €
    expect(acquisitionInMonths({ ...kombi, acquisitionDate: "2026-12-20", cost: 49_999 }, 2026, [12])).toBe(49_999);
    expect(acquisitionInMonths({ ...kombi, cost: 50_000 }, 2026, JAHR)).toBe(10_000);
  });

  it("verteilt nachträgliche Kosten über eigene fünf Jahre, unabhängig von der Nutzungsdauer (Beispiel UStAE 15a.8 Abs. 1)", () => {
    const car = { ...kombi, acquisitionDate: "2021-07-01", usefulLifeMonths: 48 };
    const jahre = (additions: { date: string; amount: number }[]) =>
      [2022, 2023, 2024, 2027, 2028, 2029].map((year) => additionsInMonths(car, additions, year, JAHR));
    // Angefallen am 31.01.2023: 01.02.2023 bis 31.01.2028
    expect(jahre([{ date: "2023-01-31", amount: 600_000 }])).toEqual([0, 110_000, 120_000, 120_000, 10_000, 0]);
    const zwei = [
      { date: "2023-01-31", amount: 600_000 },
      { date: "2024-01-05", amount: 30_000 },
    ];
    expect(jahre(zwei)).toEqual([0, 110_000, 126_000, 126_000, 16_000, 0]);
    expect(additionsInMonths(car, [], 2023, JAHR)).toBe(0);
  });

  it("zählt vor „In Haben ab“ und nach dem Abgang nicht", () => {
    expect(acquisitionInMonths({ ...kombi, openingDate: "2027-07-01" }, 2027, JAHR)).toBe(360_000);
    expect(acquisitionInMonths({ ...kombi, disposalDate: "2027-03-15" }, 2027, JAHR)).toBe(180_000);
  });
});

describe("Buchung", () => {
  const gesamt = { withdrawal: 220_000, vatBase: 224_000, vat: 42_560 };

  it.each([
    ["SKR03", "1800", "8921", "1776"],
    ["SKR04", "2100", "4645", "3806"],
  ] as const)("%s: Privatentnahmen an Kfz-Nutzung und Umsatzsteuer", (kontenrahmen, privat, erloes, ust) => {
    expect(tripLogPrivateUsePosting(gesamt, [], kontenrahmen).map((l) => [l.account, l.debit, l.credit])).toEqual([
      [privat, 262_560, 0],
      [erloes, 0, 220_000],
      [ust, 0, 42_560],
    ]);
  });

  it("zieht beim Jahr ab, was für seine Zeiträume schon gebucht ist", () => {
    const gebucht = [
      { withdrawal: 50_000, vatBase: 40_000, vat: 7_600 },
      { withdrawal: 60_000, vatBase: 60_000, vat: 11_400 },
    ];
    const lines = tripLogPrivateUsePosting(gesamt, gebucht, "SKR03");
    expect(saldo(lines)).toBe(0);
    // 8921: 2.200 € − (400 € + 600 €); 8924: 0 € − 100 €, also ins Soll
    expect(lines.map((l) => [l.account, l.debit, l.credit])).toEqual([
      ["1800", 133_560, 0],
      ["8921", 0, 120_000],
      ["1776", 0, 23_560],
      ["8924", 10_000, 0],
    ]);
  });

  it("dreht die Seiten, wenn im Jahr zu viel gebucht war", () => {
    const lines = tripLogPrivateUsePosting({ withdrawal: 10_000, vatBase: 10_000, vat: 1_900 }, [{ withdrawal: 30_000, vatBase: 30_000, vat: 5_700 }], "SKR04");
    expect(saldo(lines)).toBe(0);
    expect(lines).toEqual([
      { account: "2100", debit: 0, credit: 23_800, taxCode: null },
      { account: "4645", debit: 20_000, credit: 0, taxCode: "USt19" },
      { account: "3806", debit: 3_800, credit: 0, taxCode: "USt19" },
    ]);
  });

  it.each([
    ["im Zeitraum", gesamt, { withdrawal: 50_000, vatBase: 40_000, vat: 7_600 }],
    ["im Jahr", { withdrawal: 250_000, vatBase: 200_000, vat: 38_000 }, { withdrawal: 20_000, vatBase: 30_000, vat: 5_700 }],
  ])("lässt den Steuerschlüssel weg, wenn er nur %s passt", (_, jahr, zeitraum) => {
    const lines = tripLogPrivateUsePosting(jahr, [zeitraum], "SKR03");
    expect(lines.find((l) => l.account === "8921")).toEqual({ account: "8921", debit: 0, credit: 180_000, taxCode: null });
  });

  it("ohne Unterschied bleibt keine Zeile", () => {
    expect(tripLogPrivateUsePosting(gesamt, [gesamt], "SKR03")).toEqual([]);
  });
});
