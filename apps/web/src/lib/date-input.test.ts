import { describe, expect, it } from "vitest";
import {
  addMonths,
  boundsError,
  formatDateInput,
  initialDay,
  inputError,
  keyStep,
  monthJump,
  monthWeeks,
  parseDateInput,
  shortDateInput,
  yearPageStart,
} from "./date-input.ts";

describe("parseDateInput", () => {
  it("liest deutsche Eingaben mit und ohne Nullen, Trenner der Zifferntastatur und ISO", () => {
    expect(parseDateInput("3.11.2026", "2026-12-25")).toBe("2026-11-03");
    expect(parseDateInput(" 03,11,2026 ", "2026-12-25")).toBe("2026-11-03");
    expect(parseDateInput("03112026", "2026-12-25")).toBe("2026-11-03");
    expect(parseDateInput("2026-11-03", "2026-12-25")).toBe("2026-11-03");
    expect(parseDateInput("", "2026-12-25")).toBe("");
  });

  it("nimmt keinen Tag, den es nicht gibt, und keinen ohne Jahr", () => {
    expect(parseDateInput("29.02.2026", "2026-12-25")).toBeNull();
    expect(parseDateInput("29.02.2028", "2026-12-25")).toBe("2028-02-29");
    expect(parseDateInput("31.04.2026", "2026-12-25")).toBeNull();
    expect(parseDateInput("3.11.", "2026-12-25")).toBeNull();
  });

  it("liest beim Tippen ein zweistelliges Jahr, aber nicht 18 bis 20: „1.7.20“ steht auch auf dem Weg zu „1.7.2026“ (#3972)", () => {
    expect(parseDateInput("1.7.26", "2026-12-25")).toBe("2026-07-01");
    expect(parseDateInput("010726", "2026-12-25")).toBe("2026-07-01");
    expect(parseDateInput("1.7.17", "2026-12-25")).toBe("2017-07-01");
    expect(parseDateInput("1.7.21", "2026-12-25")).toBe("2021-07-01");
    for (const text of ["1.7.18", "1.7.19", "1.7.20", "010720", " 1.7.20 "]) expect(parseDateInput(text, "2026-12-25"), text).toBeNull();
  });

  it("zeigt das Datum deutsch, auch ein Jahr unter 1000 vierstellig", () => {
    expect(formatDateInput("2026-11-03")).toBe("03.11.2026");
    expect(formatDateInput("0002-01-02")).toBe("02.01.0002");
  });
});

describe("shortDateInput", () => {
  const kurz = (text: string) => shortDateInput(text, "2026-12-25");

  it.each(["1.7.26", "01.07.26", " 1,7,26 ", "1/7/26", "1-7-26", "1 7 26", "1.7,26", "010726"])("liest %j als 1. Juli 2026 (#3972)", (text) => {
    expect(kurz(text)).toBe("2026-07-01");
  });

  it("legt das Jahrhundert fest: höchstens 20 Jahre voraus, sonst das vorige", () => {
    expect(kurz("1.7.46")).toBe("2046-07-01");
    expect(kurz("1.7.47")).toBe("1947-07-01");
    expect(kurz("1.7.99")).toBe("1999-07-01");
    expect(kurz("1.7.00")).toBe("2000-07-01");
    expect(kurz("1.7.20")).toBe("2020-07-01");
    expect(shortDateInput("1.7.05", "2090-01-01")).toBe("2105-07-01");
  });

  it("nimmt nur einen Tag, den es gibt, mit genau zwei Stellen im Jahr", () => {
    expect(kurz("29.02.28")).toBe("2028-02-29");
    for (const text of ["29.02.26", "31.04.26", "1.7.", "1.7", "1.7.2", "1.7.202", "1.7.2026", "10726", "0107202", "1010726", "abc", ""]) {
      expect(kurz(text), text).toBeNull();
    }
  });
});

describe("Kalender", () => {
  it("beginnt die Woche am Montag und lässt fremde Tage leer", () => {
    // 1. November 2026 ist ein Sonntag
    const weeks = monthWeeks(2026, 11);
    expect(weeks[0]).toEqual([null, null, null, null, null, null, "2026-11-01"]);
    expect(weeks.at(-1)?.[0]).toBe("2026-11-30");
    expect(weeks.at(-1)?.slice(1)).toEqual([null, null, null, null, null, null]);
  });

  it("bleibt beim Monatswechsel am Monatsende im Monat", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("führt Tasten nach APG und hält an den Grenzen", () => {
    expect(keyStep("2026-11-04", "Home", false)).toBe("2026-11-02");
    expect(keyStep("2026-11-04", "End", false)).toBe("2026-11-08");
    expect(keyStep("2026-11-30", "ArrowRight", false)).toBe("2026-12-01");
    expect(keyStep("2026-11-04", "PageDown", true)).toBe("2027-11-04");
    expect(keyStep("2026-11-04", "ArrowDown", false, undefined, "2026-11-08")).toBe("2026-11-08");
    expect(keyStep("2026-11-04", "Enter", false)).toBeNull();
  });

  it("öffnet im erkennbaren Monat innerhalb der Grenzen, sonst auf dem bisherigen Tag", () => {
    const start = (draft: string, max?: string) => initialDay("2026-12-08", "2026-12-11", undefined, max, draft);
    expect(start(" 31042026 ")).toBe("2026-04-30");
    expect(start("2028-02-31")).toBe("2028-02-29");
    expect(start("00.04.2026")).toBe("2026-04-01");
    expect(start("31.04.2026", "2026-04-15")).toBe("2026-04-15");
    expect(start("31.13.2026")).toBe("2026-12-08");
    expect(start("1.7.26")).toBe("2026-07-01");
    expect(start("31.04.26")).toBe("2026-04-30");
    expect(start("abc")).toBe("2026-12-08");
  });

  it("behält beim Tippen den erkennbaren einstelligen Monat, wenn der Tag zweistellig wird", () => {
    const start = (text: string) => initialDay("2026-12-08", "2026-12-11", undefined, undefined, text);
    expect(start("2026-4-3")).toBe("2026-04-03");
    expect(start("2026-4-30")).toBe("2026-04-30");
    expect(parseDateInput("2026-4-30", "2026-12-25")).toBeNull();
  });

  it.each(["2026-04", "2026-04-", "04.2026", ".04.2026"])("öffnet bei %s im erkennbaren Monat, ohne einen Tag zu übernehmen", (text) => {
    expect(parseDateInput(text, "2026-12-25")).toBeNull();
    expect(initialDay("2026-12-08", "2026-12-11", undefined, undefined, text)).toBe("2026-04-01");
  });

  it("öffnet auf dem gewählten Tag, sonst heute, in die Grenzen gerückt", () => {
    expect(initialDay("2026-03-01", "2026-12-09")).toBe("2026-03-01");
    expect(initialDay("", "2026-12-09", undefined, "2026-11-14")).toBe("2026-11-14");
  });
});

describe("Fehler am Feld", () => {
  it("nennt die Grenzen, die gesetzt sind", () => {
    expect(boundsError("2025-12-31", "2026-01-01", "2026-11-14")).toBe("Wähle einen Tag vom 01.01.2026 bis 14.11.2026.");
    expect(boundsError("2025-12-31", "2026-01-01")).toBe("Wähle einen Tag ab dem 01.01.2026.");
    expect(boundsError("2026-11-15", undefined, "2026-11-14")).toBe("Wähle einen Tag bis zum 14.11.2026.");
    expect(boundsError("2026-11-14", "2026-01-01", "2026-11-14")).toBeNull();
    expect(boundsError("", "2026-01-01", "2026-11-14")).toBeNull();
  });

  it("meldet getippten Text, der kein Tag ist, vor den Grenzen", () => {
    const kein = "Trag ein gültiges Datum als TT.MM.JJJJ ein, etwa 03.11.2026.";
    expect(inputError("abc", "", "2026-01-01", "2026-12-31", "2026-11-03")).toBe(kein);
    expect(inputError(null, "2027-01-01", "2026-01-01", "2026-12-31", "2026-11-03")).toBe("Wähle einen Tag vom 01.01.2026 bis 31.12.2026.");
    expect(inputError(null, "2026-05-01", "2026-01-01", "2026-12-31", "2026-11-03")).toBeNull();
    expect(inputError("", "", "2026-01-01", "2026-12-31", "2026-11-03")).toBeNull();
  });

  it("nennt bei einem Tag, den es nicht gibt, den Grund statt des Formats", () => {
    const fehler = (text: string) => inputError(text, "2026-05-01", undefined, undefined, "2026-11-03");
    expect(fehler("31.04.2026")).toBe("Den 31.04.2026 gibt es nicht, der April hat 30 Tage.");
    expect(fehler("31.4.2026")).toBe("Den 31.04.2026 gibt es nicht, der April hat 30 Tage.");
    expect(fehler("31042026")).toBe("Den 31.04.2026 gibt es nicht, der April hat 30 Tage.");
    expect(fehler("2026-04-31")).toBe("Den 31.04.2026 gibt es nicht, der April hat 30 Tage.");
    expect(fehler("29.02.2026")).toBe("Den 29.02.2026 gibt es nicht, der Februar 2026 hat 28 Tage.");
    expect(fehler("12.13.2026")).toBe("Den 12.13.2026 gibt es nicht, ein Jahr hat 12 Monate.");
    expect(fehler("00.04.2026")).toBe("Den 00.04.2026 gibt es nicht.");
    expect(fehler("31.04.26")).toBe("Den 31.04.2026 gibt es nicht, der April hat 30 Tage.");
    expect(fehler("290226")).toBe("Den 29.02.2026 gibt es nicht, der Februar 2026 hat 28 Tage.");
  });
});

describe("Jahresraster", () => {
  it("zeigt zwölf Jahre, die mit einem Vielfachen von zwölf beginnen", () => {
    expect(yearPageStart(2026)).toBe(2016);
    expect(yearPageStart(2016)).toBe(2016);
    expect(yearPageStart(2015)).toBe(2004);
    expect(yearPageStart(1988)).toBe(1980);
  });
});

describe("Sprung zu Monat und Jahr", () => {
  it("behält den Tag, höchstens den letzten des Monats", () => {
    expect(monthJump("2026-01-31", 2028, 2)).toBe("2028-02-29");
    expect(monthJump("2026-11-03", 2019, 4)).toBe("2019-04-03");
  });

  it("rückt in die Grenzen", () => {
    expect(monthJump("2026-11-20", 2026, 1, "2026-01-25")).toBe("2026-01-25");
    expect(monthJump("2026-11-03", 2026, 12, undefined, "2026-12-01")).toBe("2026-12-01");
  });
});
