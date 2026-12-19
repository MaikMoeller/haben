import { describe, expect, it } from "vitest";
import { AUSSTEHEND_TAGE, paypalFenster as abrufFenster, paypalNaechsterStart as naechsterAbrufStart } from "./paypal-regeln.ts";

describe("naechsterAbrufStart", () => {
  const jetzt = new Date("2026-11-07T10:00:00Z");
  it("beginnt zehn Tage vor dem Tag des Abrufs, nie vor dem bisherigen Start", () => {
    expect(naechsterAbrufStart("2026-10-01", jetzt)).toBe("2026-10-28");
    expect(naechsterAbrufStart("2026-11-06", jetzt)).toBe("2026-11-06");
  });
  it("beginnt am Tag der ältesten ausstehenden Zahlung, wenn sie vor dem Überlapp liegt", () => {
    expect(naechsterAbrufStart("2026-10-01", jetzt, "2026-10-21")).toBe("2026-10-21");
    expect(naechsterAbrufStart("2026-10-01", jetzt, "2026-11-06")).toBe("2026-10-28");
  });
  it("hält eine ausstehende Zahlung höchstens 45 Tage zurück und nie vor dem bisherigen Start", () => {
    expect(AUSSTEHEND_TAGE).toBe(45);
    expect(naechsterAbrufStart("2026-01-01", jetzt, "2026-08-01")).toBe("2026-09-23");
    expect(naechsterAbrufStart("2026-10-10", jetzt, "2026-08-01")).toBe("2026-10-10");
  });
});

describe("abrufFenster", () => {
  it("reicht vom Start bis zum Tag des Abrufs in UTC", () => {
    expect(abrufFenster("2026-11-01", new Date("2026-11-07T10:00:00Z"))).toEqual({ dateFrom: "2026-11-01", dateTo: "2026-11-07" });
  });
  it("beginnt nach Mitternacht in Deutschland nicht nach seinem Ende: Der Start ist der deutsche Tag, das Ende noch der UTC-Vortag", () => {
    // 0:30 Uhr in Berlin, in UTC noch der 19.: Der erste Start (today()) ist schon der 20.
    expect(abrufFenster("2026-11-20", new Date("2026-11-19T23:30:00Z"))).toEqual({ dateFrom: "2026-11-19", dateTo: "2026-11-19" });
  });
});
