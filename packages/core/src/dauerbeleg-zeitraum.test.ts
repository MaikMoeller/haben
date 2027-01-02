import { describe, expect, it } from "vitest";
import { folgezeitraum } from "./dauerbeleg-zeitraum.ts";

describe("Intervall aus dem Leistungszeitraum (#4479)", () => {
  it.each([
    ["Monat", "2027-01-01", "2027-01-31", "P1M", "2027-02-01"],
    ["Monat ab dem 15.", "2026-12-15", "2027-01-14", "P1M", "2027-01-15"],
    ["Februar", "2027-02-01", "2027-02-28", "P1M", "2027-03-01"],
    ["Februar im Schaltjahr", "2028-02-01", "2028-02-29", "P1M", "2028-03-01"],
    ["Quartal", "2026-10-01", "2026-12-31", "P3M", "2027-01-01"],
    ["halbes Jahr", "2026-07-01", "2026-12-31", "P6M", "2027-01-01"],
    ["Jahr", "2026-11-01", "2027-10-31", "P1Y", "2027-11-01"],
    ["Jahr bis zum Beginn des nächsten", "2026-11-01", "2027-11-01", "P1Y", "2027-11-01"],
    ["Jahr ab dem 29. Februar", "2028-02-29", "2029-02-27", "P1Y", "2029-02-28"],
    ["Monat ab dem 31.", "2027-01-31", "2027-02-27", "P1M", "2027-02-28"],
  ])("%s: %s bis %s", (_name, from, to, recurrence, nextDate) => {
    expect(folgezeitraum(from, to)).toEqual({ recurrence, nextDate });
  });

  it.each([
    ["ein Tag", "2026-11-01", "2026-11-01"],
    ["zwei Wochen", "2026-11-01", "2026-11-14"],
    ["zwei Monate", "2026-11-01", "2026-12-31"],
    ["zwei Jahre", "2026-11-01", "2028-10-31"],
    ["ein Tag zu viel", "2026-11-01", "2027-11-02"],
    ["ein Tag zu wenig", "2026-11-01", "2027-10-30"],
    ["vertauscht", "2027-10-31", "2026-11-01"],
    ["ohne Beginn", null, "2027-10-31"],
    ["ohne Ende", "2026-11-01", null],
  ])("kein Intervall: %s", (_name, from, to) => {
    expect(folgezeitraum(from, to)).toBeNull();
  });
});
