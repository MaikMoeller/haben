import { describe, expect, it } from "vitest";
import { depreciationSchedule, type ScheduleAsset } from "./afa.ts";
import { monthIndex } from "./afa-stufenplan.ts";
import { specialDepreciationIssues } from "./afa-sonder.ts";
import { afaBuchungstag, afaMonate } from "./bwa-afa.ts";
import { anlagenspiegelZeile } from "./ebilanz.ts";
import { iabAbgangZuFrueh } from "./iab.ts";

/*
 * Abschreibung im Wirtschaftsjahr (#2880): Firma mit Beginn Oktober, Jahr 2026 = 01.10.2025 bis 30.09.2026. Zwölftelung
 * nach Monaten im Wirtschaftsjahr (§ 7 Abs. 1 Satz 4 EStG), Sammelposten über fünf Wirtschaftsjahre (§ 6 Abs. 2a EStG),
 * Sonder-AfA im Wirtschaftsjahr der Anschaffung und den vier folgenden (§ 7g Abs. 5 EStG), Verbleib bis zum Ende des
 * folgenden Wirtschaftsjahres (§ 7g Abs. 4 EStG).
 */

const OKTOBER = 10;
const plan = (asset: Partial<ScheduleAsset>) =>
  depreciationSchedule({ acquisitionDate: "2025-11-15", cost: 1_200_000, method: "linear", usefulLifeMonths: 36, beginnMonat: OKTOBER, ...asset });
const zeilen = (rows: ReturnType<typeof plan>) => rows.map((r) => [r.year, r.depreciation, r.closing]);

describe("AfA im Wirtschaftsjahr ab Oktober", () => {
  it("linear: elf Monate im ersten Wirtschaftsjahr (November bis September), danach zwölf", () => {
    expect(zeilen(plan({}))).toEqual([
      [2026, 366_667, 833_333],
      [2027, 400_000, 433_333],
      [2028, 400_000, 33_333],
      [2029, 33_333, 0],
    ]);
    // Kalenderjahr wie bisher: zwei Monate im Jahr der Anschaffung
    expect(zeilen(plan({ beginnMonat: undefined }))[0]).toEqual([2025, 66_667, 1_133_333]);
  });

  it("Abgang am 05.10.2026 gehört zum Jahr 2027, abgeschrieben bis Oktober", () => {
    expect(plan({ disposalDate: "2026-10-05" }).map((r) => [r.year, r.depreciation, r.disposal])).toEqual([
      [2026, 366_667, 0],
      [2027, 33_333, 800_000],
    ]);
  });

  it("Sammelposten über fünf Wirtschaftsjahre", () => {
    const rows = plan({ method: "sammelposten", cost: 50_000, usefulLifeMonths: null });
    expect(rows.map((r) => [r.year, r.depreciation])).toEqual([
      [2026, 10_000],
      [2027, 10_000],
      [2028, 10_000],
      [2029, 10_000],
      [2030, 10_000],
    ]);
  });

  it("degressiv: Satz zeitanteilig für elf Monate im ersten Wirtschaftsjahr", () => {
    const rows = plan({ method: "degressiv", usefulLifeMonths: 120, degressiveRate: 3000 });
    expect(rows[0]).toMatchObject({ year: 2026, depreciation: 330_000, closing: 870_000 });
    expect(rows[1]).toMatchObject({ year: 2027, depreciation: 261_000 });
  });

  it("Sonder-AfA im Wirtschaftsjahr der Anschaffung und den vier folgenden", () => {
    expect(specialDepreciationIssues("2025-11-15", 1_200_000, [{ year: 2026, amount: 100_000 }], OKTOBER)).toEqual([]);
    expect(specialDepreciationIssues("2025-11-15", 1_200_000, [{ year: 2030, amount: 100_000 }], OKTOBER)).toEqual([]);
    expect(specialDepreciationIssues("2025-11-15", 1_200_000, [{ year: 2025, amount: 100_000 }], OKTOBER)).toHaveLength(1);
    expect(specialDepreciationIssues("2025-11-15", 1_200_000, [{ year: 2031, amount: 100_000 }], OKTOBER)).toHaveLength(1);
    const rows = plan({ specialDepreciation: [{ year: 2026, amount: 240_000 }] });
    expect(rows[0]).toMatchObject({ year: 2026, depreciation: 366_667, specialDepreciation: 240_000, closing: 593_333 });
  });

  it("Übernahme zum ersten Tag des Wirtschaftsjahres", () => {
    const degressiv = { method: "degressiv" as const, usefulLifeMonths: 120, degressiveRate: 3000 };
    expect(() => plan({ ...degressiv, opening: { date: "2027-01-01", bookValue: 609_000 } })).toThrow("nur zum 01.10. eines Jahres");
    expect(plan({ ...degressiv, opening: { date: "2026-10-01", bookValue: 870_000 } })[0]).toMatchObject({
      year: 2027,
      opening: 870_000,
      depreciation: 261_000,
    });
  });

  it("IAB: Verbleib bis zum Ende des folgenden Wirtschaftsjahres", () => {
    expect(iabAbgangZuFrueh("2025-11-15", "2027-09-29", OKTOBER)).toBe(true);
    expect(iabAbgangZuFrueh("2025-11-15", "2027-09-30", OKTOBER)).toBe(false);
    expect(iabAbgangZuFrueh("2025-11-15", "2026-12-30")).toBe(true);
  });

  it("BWA und Anlagenspiegel: Buchungstag am 30.09., Monate des Wirtschaftsjahres, Zugang im Jahr 2026", () => {
    expect(afaBuchungstag({ jahr: 2026, disposalDate: null, beginnMonat: OKTOBER })).toBe("2026-09-30");
    const anlage = { method: "linear" as const, acquisitionDate: "2025-11-15", openingDate: null, disposalDate: null, usefulLifeMonths: 36 };
    expect(afaMonate({ ...anlage, jahr: 2026, beginnMonat: OKTOBER })).toEqual([monthIndex("2025-11-01"), monthIndex("2026-09-01")]);
    expect(afaMonate({ ...anlage, jahr: 2027, beginnMonat: OKTOBER })).toEqual([monthIndex("2026-10-01"), monthIndex("2027-09-01")]);
    const asset = { acquisitionDate: "2025-11-15", cost: 1_200_000, method: "linear" as const, usefulLifeMonths: 36, beginnMonat: OKTOBER, account: "0320" };
    const zeile = anlagenspiegelZeile("SKR03", asset, depreciationSchedule(asset), 2026);
    expect(zeile).toMatchObject({ afaJahr: 366_667 });
    expect(anlagenspiegelZeile("SKR03", asset, depreciationSchedule(asset), 2025)).toBeNull();
  });
});
