import { describe, expect, it } from "vitest";
import { checkYearStart } from "./jahresbeginn.ts";

const DECEMBER = new Date("2026-12-01T08:00:00Z");

describe("Werte des nächsten Jahres im Dezember", () => {
  it("meldet vor Dezember nichts", () => {
    expect(checkYearStart({ today: new Date("2026-11-30T12:00:00Z"), papYears: [2026], svYears: [2026], auslandYears: [2026] })).toEqual({
      befunde: [],
      warnungen: [],
    });
  });

  it("meldet ab Dezember PAP und Sozialversicherung des nächsten Jahres getrennt, auch ohne Veröffentlichung", () => {
    const e = checkYearStart({ today: DECEMBER, papYears: [2026], svYears: [2026], auslandYears: [2026] });
    expect(e.warnungen).toEqual([]);
    expect(e.befunde.map((b) => [b.schluessel, b.titel])).toEqual([
      ["pap-2027-fehlt", "Lohnsteuer-PAP 2027 fehlt in Haben"],
      ["sv-2027-fehlt", "Minijob-Werte 2027 fehlen in Haben"],
      ["ausland-2027-fehlt", "Auslandspauschalen 2027 fehlen in Haben"],
    ]);
    expect(e.befunde[0]?.text).toContain("Ab dem 1. Januar 2027 rechnet Haben ohne ihn keine Lohnsteuer");
    expect(e.befunde[0]?.text).toContain("[jahreswerte:pap-2027]");
    expect(e.befunde[1]?.text).toContain("[jahreswerte:sv-2027]");
    expect(e.befunde[1]?.text).toContain("SKILL.md#sozialversicherung");
    expect(e.befunde[2]?.text).toContain("SKILL.md#auslandspauschalen");
  });

  it("meldet nur, was fehlt", () => {
    expect(checkYearStart({ today: DECEMBER, papYears: [2026, 2027], svYears: [2026], auslandYears: [2026, 2027] }).befunde.map((b) => b.schluessel)).toEqual([
      "sv-2027-fehlt",
    ]);
    expect(checkYearStart({ today: DECEMBER, papYears: [2026, 2027], svYears: [2026, 2027], auslandYears: [2026, 2027] }).befunde).toEqual([]);
  });

  it("meldet im Januar nichts mehr; dann schlägt der Jahreswechsel-Test in der CI fehl", () => {
    expect(checkYearStart({ today: new Date("2027-01-04T08:00:00Z"), papYears: [2026], svYears: [2026], auslandYears: [2026] }).befunde).toEqual([]);
  });
});
