import { describe, expect, it } from "vitest";
import { addDays } from "./holidays.ts";
import {
  addMonthsAnchored,
  fillPlaceholders,
  recurrenceDueDates,
  recurringAnchorDay,
  invoiceServicePeriod,
  invoiceRecurrenceDueDate,
  invoiceRecurrenceSchedule,
  nextRecurrenceDate,
  nthRecurrenceDate,
  servicePeriodFor,
  servicePeriodModes,
} from "./recurring.ts";

describe("wiederkehrende Rechnungen", () => {
  it("rechnet freie Monats- und Jahresintervalle mit dem ursprünglichen Ankertag", () => {
    const dates = [0, 1, 2, 3].map((n) => nthRecurrenceDate("2027-01-31", "P4M", 31, n));
    expect(dates).toEqual(["2027-01-31", "2027-05-31", "2027-09-30", "2028-01-31"]);
    expect(invoiceServicePeriod("2027-05-31", "P4M", "laufend")).toEqual({ from: "2027-05-01", to: "2027-08-31" });
    expect(invoiceServicePeriod("2027-05-31", "P4M", "vorher")).toEqual({ from: "2027-01-01", to: "2027-04-30" });
    expect(invoiceServicePeriod("2027-05-31", "P4M", "bis")).toEqual({ from: "2027-02-01", to: "2027-05-31" });
    expect(invoiceServicePeriod("2027-05-31", "P4M", "keiner")).toBeNull();
    expect(nextRecurrenceDate("2028-02-29", "P3Y", 29)).toBe("2031-02-28");
    expect(nthRecurrenceDate("2028-02-29", "P3Y", 29, 4)).toBe("2040-02-29");
  });

  it("berechnet die Fälligkeit mit Feiertagen auch an den Kalendergrenzen", () => {
    expect(invoiceRecurrenceDueDate("0001-01-31", 30, null)).toBe("0001-03-02");
    expect(invoiceRecurrenceDueDate("9999-12-31", 14, null)).toBeNull();
    expect(invoiceRecurrenceDueDate("9999-12-30", 1, null)).toBe("9999-12-31");
    expect(invoiceRecurrenceDueDate("9999-12-31", 0, null)).toBe("9999-12-31");
  });

  it("begrenzt Rechnungstermine und Leistungszeiträume auf vierstellige Kalenderjahre ohne Jahr null", () => {
    expect(invoiceRecurrenceSchedule("2027-02-31", "P4M", "keiner")).toBeNull();
    expect(invoiceRecurrenceSchedule("0000-12-31", "P4M", "keiner")).toBeNull();
    expect(invoiceRecurrenceSchedule("0001-04-30", "P4M", "vorher")).toBeNull();
    expect(invoiceRecurrenceSchedule("0001-04-30", "P4M", "bis")).toEqual({
      nextDate: "0001-08-30",
      period: { from: "0001-01-01", to: "0001-04-30" },
    });
    expect(invoiceRecurrenceSchedule("0001-05-31", "P4M", "vorher")).toEqual({
      nextDate: "0001-09-30",
      period: { from: "0001-01-01", to: "0001-04-30" },
    });
    expect(invoiceRecurrenceSchedule("2027-01-31", "P7972Y", "keiner")).toEqual({ nextDate: "9999-01-31", period: null });
    expect(invoiceRecurrenceSchedule("9999-12-31", "P1M", "laufend")).toEqual({
      nextDate: null,
      period: { from: "9999-12-01", to: "9999-12-31" },
    });
    expect(invoiceRecurrenceSchedule("9999-12-31", "P2M", "laufend")).toBeNull();
    expect(recurrenceDueDates("9999-08-31", "P4M", 31, "9999-12-31", null)).toEqual(["9999-08-31", "9999-12-31"]);
  });

  it("Monatsende bleibt am Ankertag", () => {
    expect(addMonthsAnchored("2026-01-31", 1, 31)).toBe("2026-02-28");
    expect(addMonthsAnchored("2026-02-28", 1, 31)).toBe("2026-03-31");
    expect(addMonthsAnchored("2026-11-15", 3, 15)).toBe("2027-02-15");
    expect(addMonthsAnchored("2028-01-31", 1, 31)).toBe("2028-02-29");
  });

  it("Leistungszeitraum laufend und vergangen", () => {
    expect(servicePeriodFor("2026-11-03", 1, "laufend")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(servicePeriodFor("2026-01-03", 1, "vorher")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(servicePeriodFor("2026-11-03", 3, "laufend")).toEqual({ from: "2026-11-01", to: "2027-01-31" });
    expect(servicePeriodFor("2026-11-03", 12, "keiner")).toBeNull();
  });

  it("Platzhalter", () => {
    expect(fillPlaceholders("Wartung {monat} {jahr} ({quartal})", { from: "2026-11-01", to: "2026-11-30" })).toBe("Wartung November 2026 (Q4)");
    expect(fillPlaceholders("Hosting {zeitraum}", { from: "2026-10-01", to: "2026-12-31" })).toBe("Hosting Oktober – Dezember 2026");
    expect(fillPlaceholders("{zeitraum}", { from: "2026-11-01", to: "2027-01-31" })).toBe("November 2026 – Januar 2027");
  });

  it("höchstens 120 fällige Termine (TDD-Review #2966)", () => {
    const termine = recurrenceDueDates("2010-01-15", "P1M", 15, "2026-12-11", null);
    expect(termine).toHaveLength(120);
    expect(termine.at(-1)).toBe("2019-12-15");
  });
});

describe("wiederkehrende Rechnungen mit Dauer nach ISO 8601 (#1691)", () => {
  it("Termine in Wochen über Monats- und Jahreswechsel, ohne Ankertag", () => {
    expect(recurrenceDueDates("2026-11-23", "P1W", 23, "2026-12-14", null)).toEqual(["2026-11-23", "2026-11-30", "2026-12-07", "2026-12-14"]);
    expect(recurrenceDueDates("2026-12-21", "P1W", 21, "2027-01-11", null)).toEqual(["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11"]);
    expect(recurrenceDueDates("2026-12-18", "P2W", 18, "2027-01-31", "2027-01-20")).toEqual(["2026-12-18", "2027-01-01", "2027-01-15"]);
    expect(recurrenceDueDates("2026-12-14", "P4W", 14, "2027-02-28", null)).toEqual(["2026-12-14", "2027-01-11", "2027-02-08"]);
    // Schaltjahr: 29. Februar liegt dazwischen
    expect(nextRecurrenceDate("2028-02-26", "P1W", 26)).toBe("2028-03-04");
    expect(nextRecurrenceDate("2026-01-31", "P2W", 31)).toBe("2026-02-14");
  });

  it("Monate und Jahre rechnen weiter am Ankertag", () => {
    expect(nextRecurrenceDate("2026-01-31", "P1M", 31)).toBe("2026-02-28");
    expect(nextRecurrenceDate("2026-12-31", "P2M", 31)).toBe("2027-02-28");
    expect(nextRecurrenceDate("2027-02-28", "P2M", 31)).toBe("2027-04-30");
    expect(nextRecurrenceDate("2028-02-29", "P1Y", 29)).toBe("2029-02-28");
    expect(nthRecurrenceDate("2027-01-31", "P1M", 31, 2)).toBe("2027-03-31");
    expect(recurrenceDueDates("2026-08-01", "P1M", 1, "2026-10-02", null)).toEqual(["2026-08-01", "2026-09-01", "2026-10-01"]);
  });

  it("Leistungszeitraum: die Wochen ab dem Termin oder davor, Monate wie bisher", () => {
    expect(invoiceServicePeriod("2026-12-28", "P1W", "laufend")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(invoiceServicePeriod("2027-01-04", "P1W", "vorher")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(invoiceServicePeriod("2026-11-23", "P2W", "laufend")).toEqual({ from: "2026-11-23", to: "2026-12-06" });
    expect(invoiceServicePeriod("2026-12-14", "P4W", "vorher")).toEqual({ from: "2026-11-16", to: "2026-12-13" });
    expect(invoiceServicePeriod("2026-11-23", "P2W", "keiner")).toBeNull();
    expect(invoiceServicePeriod("2026-11-03", "P1M", "laufend")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(invoiceServicePeriod("2026-12-03", "P2M", "laufend")).toEqual({ from: "2026-12-01", to: "2027-01-31" });
    expect(invoiceServicePeriod("2027-01-03", "P1Y", "vorher")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });

  it("{zeitraum} nennt bei Wochen die Tage", () => {
    expect(fillPlaceholders("Support {zeitraum}", { from: "2026-12-28", to: "2027-01-03" })).toBe("Support 28.12.2026 – 03.01.2027");
    expect(fillPlaceholders("{zeitraum}", { from: "2026-11-23", to: "2026-11-29" })).toBe("23.11.2026 – 29.11.2026");
    expect(fillPlaceholders("{monat} {jahr}", { from: "2026-11-23", to: "2026-11-29" })).toBe("November 2026");
    // Ohne Leistungszeitraum bleibt es der Monat des Rechnungsdatums
    expect(fillPlaceholders("{zeitraum}", { from: "2026-11-23", to: "2026-11-23" })).toBe("November 2026");
  });

  it("Bezeichnungen des Leistungszeitraums je nach Intervall", () => {
    expect(servicePeriodModes("P1M").laufend).toEqual({ label: "Laufender Zeitraum", description: "Ab dem Rechnungsmonat, etwa bei Vorauszahlung." });
    expect(servicePeriodModes("P4W").laufend).toEqual({ label: "Laufender Zeitraum", description: "Ab dem Rechnungsdatum, etwa bei Vorauszahlung." });
  });
});

describe("Leistungszeitraum bis zum Rechnungsmonat (#2516)", () => {
  it("endet mit dem Rechnungsmonat: vierteljährlich am 31.12. das abgelaufene Quartal", () => {
    expect(invoiceServicePeriod("2026-12-31", "P3M", "bis")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(invoiceServicePeriod("2026-12-31", "P1M", "bis")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(invoiceServicePeriod("2026-12-31", "P1Y", "bis")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(invoiceServicePeriod("2026-06-30", "P6M", "bis")).toEqual({ from: "2026-01-01", to: "2026-06-30" });
    // Über den Jahreswechsel und mit einem Termin mitten im Monat: ganze Monate bis einschließlich Rechnungsmonat
    expect(invoiceServicePeriod("2027-02-15", "P3M", "bis")).toEqual({ from: "2026-12-01", to: "2027-02-28" });
    expect(invoiceServicePeriod("2027-01-31", "P2M", "bis")).toEqual({ from: "2026-12-01", to: "2027-01-31" });
    expect(servicePeriodFor("2028-02-29", 1, "bis")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });

  it("bei Wochen die Tage bis einschließlich Rechnungsdatum", () => {
    expect(invoiceServicePeriod("2027-01-03", "P1W", "bis")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(invoiceServicePeriod("2026-12-06", "P2W", "bis")).toEqual({ from: "2026-11-23", to: "2026-12-06" });
    expect(invoiceServicePeriod("2026-12-13", "P4W", "bis")).toEqual({ from: "2026-11-16", to: "2026-12-13" });
  });

  it("Platzhalter nennen den abgelaufenen Zeitraum", () => {
    const quartal = invoiceServicePeriod("2026-12-31", "P3M", "bis")!;
    expect(fillPlaceholders("Wartung {quartal} {jahr}: {zeitraum}", quartal)).toBe("Wartung Q4 2026: Oktober – Dezember 2026");
  });

  it("steht in der Auswahl nach dem vergangenen Zeitraum, mit eigener Bezeichnung für Wochen", () => {
    expect(Object.keys(servicePeriodModes("P3M"))).toEqual(["laufend", "ab", "folgend", "vorher", "vortag", "bis", "keiner"]);
    expect(servicePeriodModes("P3M").bis).toEqual({ label: "Bis zum Rechnungsmonat", description: "Die Monate bis einschließlich Rechnungsmonat." });
    expect(servicePeriodModes("P2W").bis).toEqual({ label: "Bis zum Rechnungsdatum", description: "Die Tage bis einschließlich Rechnungsdatum." });
    expect(Object.keys(servicePeriodModes("P2W"))).toEqual(["laufend", "ab", "folgend", "vorher", "vortag", "bis", "keiner"]);
  });
});

describe("Leistungszeitraum ab dem Folgemonat", () => {
  it("beginnt im Monat nach dem Rechnungsmonat: Rechnung am 17.12. für Januar", () => {
    expect(invoiceServicePeriod("2026-12-17", "P1M", "folgend")).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(invoiceServicePeriod("2026-12-17", "P1Y", "folgend")).toEqual({ from: "2027-01-01", to: "2027-12-31" });
    expect(invoiceServicePeriod("2026-12-17", "P3M", "folgend")).toEqual({ from: "2027-01-01", to: "2027-03-31" });
    // Mitten im Jahr, über den Februar eines Schaltjahrs und am Monatsende
    expect(invoiceServicePeriod("2027-05-31", "P4M", "folgend")).toEqual({ from: "2027-06-01", to: "2027-09-30" });
    expect(servicePeriodFor("2028-01-31", 1, "folgend")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(servicePeriodFor("2026-11-03", 2, "folgend")).toEqual({ from: "2026-12-01", to: "2027-01-31" });
  });

  it("bei Wochen die Tage ab dem nächsten Termin", () => {
    expect(invoiceServicePeriod("2026-12-21", "P1W", "folgend")).toEqual({ from: "2026-12-28", to: "2027-01-03" });
    expect(invoiceServicePeriod("2026-11-23", "P2W", "folgend")).toEqual({ from: "2026-12-07", to: "2026-12-20" });
    expect(invoiceServicePeriod("2026-12-14", "P4W", "folgend")).toEqual({ from: "2027-01-11", to: "2027-02-07" });
    // Schließt lückenlos an den laufenden Zeitraum an und beginnt am nächsten Termin
    expect(invoiceServicePeriod("2026-11-23", "P2W", "folgend")!.from).toBe(nextRecurrenceDate("2026-11-23", "P2W", 23));
  });

  it("Platzhalter nennen den kommenden Zeitraum", () => {
    const monat = invoiceServicePeriod("2026-12-17", "P1M", "folgend")!;
    expect(fillPlaceholders("Abo {monat} {jahr} ({quartal}): {zeitraum}", monat)).toBe("Abo Januar 2027 (Q1): Januar 2027");
    const jahr = invoiceServicePeriod("2026-12-17", "P1Y", "folgend")!;
    expect(fillPlaceholders("{zeitraum}", jahr)).toBe("Januar – Dezember 2027");
  });

  it("Termin und Zeitraum für Vorschau und Lauf, bis zum Ende des Kalenders", () => {
    expect(invoiceRecurrenceSchedule("2026-12-17", "P1M", "folgend")).toEqual({
      nextDate: "2027-01-17",
      period: { from: "2027-01-01", to: "2027-01-31" },
    });
    expect(invoiceRecurrenceSchedule("9999-11-30", "P1M", "folgend")).toEqual({
      nextDate: "9999-12-30",
      period: { from: "9999-12-01", to: "9999-12-31" },
    });
    expect(invoiceRecurrenceSchedule("9999-12-31", "P1M", "folgend")).toBeNull();
  });

  it("steht in der Auswahl nach dem laufenden Zeitraum, mit eigener Beschreibung für Wochen", () => {
    expect(servicePeriodModes("P1M").folgend).toEqual({
      label: "Folgender Zeitraum",
      description: "Ab dem Monat nach dem Rechnungsmonat, etwa bei Vorauszahlung mit Vorlauf.",
    });
    expect(servicePeriodModes("P2W").folgend).toEqual({
      label: "Folgender Zeitraum",
      description: "Ab dem nächsten Rechnungstermin, etwa bei Vorauszahlung mit Vorlauf.",
    });
  });
});

describe("Leistungszeitraum ab Rechnungsdatum, auf den Tag genau (#4581)", () => {
  it("endet bei Monaten und Jahren am Tag vor dem nächsten Termin", () => {
    expect(invoiceServicePeriod("2027-11-22", "P1Y", "ab")).toEqual({ from: "2027-11-22", to: "2028-11-21" });
    expect(invoiceServicePeriod("2027-03-31", "P1Y", "ab")).toEqual({ from: "2027-03-31", to: "2028-03-30" });
    expect(invoiceServicePeriod("2027-01-15", "P1M", "ab")).toEqual({ from: "2027-01-15", to: "2027-02-14" });
    // Am Monatsersten dasselbe wie der laufende Zeitraum
    expect(invoiceServicePeriod("2027-01-01", "P3M", "ab")).toEqual(invoiceServicePeriod("2027-01-01", "P3M", "laufend"));
  });

  it("bei Wochen dasselbe wie der laufende Zeitraum", () => {
    for (const recurrence of ["P1W", "P2W", "P4W"])
      expect(invoiceServicePeriod("2026-12-28", recurrence, "ab"), recurrence).toEqual(invoiceServicePeriod("2026-12-28", recurrence, "laufend"));
  });

  it("richtet das Ende nach dem Ankertag, wenn der Termin auf das Monatsende gekürzt ist", () => {
    expect(invoiceServicePeriod("2027-02-28", "P1M", "ab", 31)).toEqual({ from: "2027-02-28", to: "2027-03-30" });
    expect(invoiceServicePeriod("2027-02-28", "P1M", "ab", 28)).toEqual({ from: "2027-02-28", to: "2027-03-27" });
    expect(invoiceRecurrenceSchedule("2027-02-28", "P1M", "ab", 31)).toEqual({ nextDate: "2027-03-31", period: { from: "2027-02-28", to: "2027-03-30" } });
  });

  it.each([
    ["monatlich am 31.", "2027-12-31", "P1M", 31, "2029-04-01"],
    ["monatlich am 30.", "2027-12-30", "P1M", 30, "2029-04-01"],
    ["jährlich am 29.02.", "2028-02-29", "P1Y", 29, "2033-03-01"],
  ])("schließt %s ohne Lücke und Überschneidung an", (_fall, start, recurrence, anchorDay, bis) => {
    const termine = recurrenceDueDates(start, recurrence, anchorDay, bis, null);
    expect(termine.length).toBeGreaterThan(5);
    const zeitraeume = termine.map((termin) => invoiceServicePeriod(termin, recurrence, "ab", anchorDay)!);
    for (const [i, { from }] of zeitraeume.entries()) if (i > 0) expect(addDays(zeitraeume[i - 1]!.to, 1)).toBe(from);
  });

  it("nutzt den Kalender bis zum letzten Tag", () => {
    expect(invoiceRecurrenceSchedule("9999-01-01", "P1Y", "ab")).toEqual({ nextDate: null, period: { from: "9999-01-01", to: "9999-12-31" } });
    expect(invoiceRecurrenceSchedule("9999-01-02", "P1Y", "ab")).toBeNull();
  });

  it("Platzhalter nennen die Tage, Monat und Jahr den Beginn", () => {
    const jahr = invoiceServicePeriod("2027-11-22", "P1Y", "ab")!;
    expect(fillPlaceholders("Wartung {monat} {jahr} ({quartal}): {zeitraum}", jahr)).toBe("Wartung November 2027 (Q4): 22.11.2027 – 21.11.2028");
  });
});

describe("Leistungszeitraum bis zum Tag vor der Rechnung, auf den Tag genau (#4633)", () => {
  it("beginnt bei Monaten und Jahren am vorigen Termin", () => {
    expect(invoiceServicePeriod("2027-11-15", "P1Y", "vortag")).toEqual({ from: "2026-11-15", to: "2027-11-14" });
    expect(invoiceServicePeriod("2027-01-15", "P3M", "vortag")).toEqual({ from: "2026-10-15", to: "2027-01-14" });
    // Am Monatsersten dasselbe wie der vergangene Zeitraum
    expect(invoiceServicePeriod("2027-01-01", "P3M", "vortag")).toEqual(invoiceServicePeriod("2027-01-01", "P3M", "vorher"));
  });

  it("bei Wochen dasselbe wie der vergangene Zeitraum", () => {
    for (const recurrence of ["P1W", "P2W", "P4W"])
      expect(invoiceServicePeriod("2027-01-06", recurrence, "vortag"), recurrence).toEqual(invoiceServicePeriod("2027-01-06", recurrence, "vorher"));
  });

  it("richtet den Beginn nach dem Ankertag, wenn der Termin auf das Monatsende gekürzt ist", () => {
    expect(invoiceServicePeriod("2027-02-28", "P1M", "vortag", 31)).toEqual({ from: "2027-01-31", to: "2027-02-27" });
    expect(invoiceServicePeriod("2027-02-28", "P1M", "vortag", 28)).toEqual({ from: "2027-01-28", to: "2027-02-27" });
    expect(invoiceServicePeriod("2027-03-31", "P1M", "vortag", 31)).toEqual({ from: "2027-02-28", to: "2027-03-30" });
    expect(invoiceServicePeriod("2028-02-29", "P1Y", "vortag", 29)).toEqual({ from: "2027-02-28", to: "2028-02-28" });
  });

  it.each([
    ["monatlich am 31.", "2027-12-31", "P1M", 31, "2029-04-01"],
    ["monatlich am 30.", "2027-12-30", "P1M", 30, "2029-04-01"],
    ["jährlich am 29.02.", "2028-02-29", "P1Y", 29, "2033-03-01"],
  ])("schließt %s ohne Lücke und Überschneidung an", (_fall, start, recurrence, anchorDay, bis) => {
    const termine = recurrenceDueDates(start, recurrence, anchorDay, bis, null);
    expect(termine.length).toBeGreaterThan(5);
    const zeitraeume = termine.map((termin) => invoiceServicePeriod(termin, recurrence, "vortag", anchorDay)!);
    for (const [i, { from }] of zeitraeume.entries()) if (i > 0) expect(addDays(zeitraeume[i - 1]!.to, 1)).toBe(from);
  });

  it("steht in der Auswahl mit eigener Beschreibung für Wochen", () => {
    expect(servicePeriodModes("P1M").vortag).toEqual({
      label: "Bis zum Vortag",
      description: "Auf den Tag genau ab dem vorigen Termin, etwa bei einem Vertrag ab Monatsmitte.",
    });
    expect(servicePeriodModes("P2W").vortag).toEqual({ label: "Bis zum Vortag", description: "Bei Wochen dasselbe wie der vergangene Zeitraum." });
  });

  it("nutzt den Kalender ab dem ersten Tag", () => {
    expect(invoiceRecurrenceSchedule("0002-01-01", "P1Y", "vortag")?.period).toEqual({ from: "0001-01-01", to: "0001-12-31" });
    expect(invoiceRecurrenceSchedule("0001-12-31", "P1Y", "vortag")).toBeNull();
  });

  it("Platzhalter nennen die Tage, Monat und Jahr den Beginn", () => {
    const jahr = invoiceServicePeriod("2027-11-15", "P1Y", "vortag")!;
    expect(fillPlaceholders("Wartung {monat} {jahr} ({quartal}): {zeitraum}", jahr)).toBe("Wartung November 2026 (Q4): 15.11.2026 – 14.11.2027");
  });
});

describe("Ankertag nach einer Änderung", () => {
  it("bleibt nur, solange eine Monatsvorlage ihren Termin behält", () => {
    const monat = { nextDate: "2027-02-28", recurrence: "P1M", anchorDay: 31 };
    expect(recurringAnchorDay(monat, "2027-02-28")).toBe(31);
    expect(recurringAnchorDay(monat, "2027-02-27")).toBe(27);
    expect(recurringAnchorDay({ ...monat, recurrence: "P2W" }, "2027-02-28")).toBe(28);
  });
});
