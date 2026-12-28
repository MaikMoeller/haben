import { describe, expect, it } from "vitest";
import { berlinDateHour, berlinInstant, sendTimeLabel, sendTimeProblem, suggestedSendTime } from "./send-time.ts";

const iso = (date: string, hour: number) => berlinInstant(date, hour)?.toISOString() ?? null;

describe("Versandtermin in Berliner Zeit (#4062)", () => {
  it("rechnet volle Stunden im Winter und im Sommer richtig um", () => {
    expect(iso("2026-12-28", 8)).toBe("2026-12-28T07:00:00.000Z");
    expect(iso("2026-07-01", 8)).toBe("2026-07-01T06:00:00.000Z");
    // Mitternacht gehört zum Berliner Tag, in UTC ist es noch der Vortag
    expect(iso("2026-07-01", 0)).toBe("2026-06-30T22:00:00.000Z");
    expect(iso("2026-01-01", 0)).toBe("2025-12-31T23:00:00.000Z");
  });

  it("trifft 8 Uhr auch an den Tagen der Zeitumstellung, und die fehlende Stunde gibt es nicht", () => {
    expect(iso("2027-03-28", 1)).toBe("2027-03-28T00:00:00.000Z");
    expect(iso("2027-03-28", 2)).toBeNull();
    expect(iso("2027-03-28", 3)).toBe("2027-03-28T01:00:00.000Z");
    expect(iso("2027-03-28", 8)).toBe("2027-03-28T06:00:00.000Z");
    // Die doppelte Stunde im Oktober zählt beim ersten Mal, noch in Sommerzeit
    expect(iso("2026-10-25", 2)).toBe("2026-10-25T00:00:00.000Z");
    expect(iso("2026-10-25", 3)).toBe("2026-10-25T02:00:00.000Z");
    expect(iso("2026-10-25", 8)).toBe("2026-10-25T07:00:00.000Z");
  });

  it("findet Tag und Stunde zu einem Zeitpunkt zurück", () => {
    for (const [date, hour] of [
      ["2027-03-28", 3],
      ["2026-10-25", 2],
      ["2026-12-31", 23],
      ["2027-01-01", 0],
    ] as const)
      expect(berlinDateHour(berlinInstant(date, hour)!)).toEqual({ date, hour });
  });

  it("weist ungültige Tage und Stunden ab", () => {
    for (const [date, hour] of [
      ["2026-02-30", 8],
      ["2026-13-01", 8],
      ["morgen", 8],
      ["2026-12-28", 24],
      ["2026-12-28", -1],
      ["2026-12-28", 8.5],
    ] as const)
      expect(berlinInstant(date, hour)).toBeNull();
  });
});

describe("Vorschlag: nächster Werktag um 8 Uhr (#4062)", () => {
  const vorschlag = (now: string, land: Parameters<typeof suggestedSendTime>[1] = null) => suggestedSendTime(new Date(now), land);

  it("nimmt nach 8 Uhr den nächsten Tag und davor denselben", () => {
    expect(vorschlag("2026-05-11T20:40:00Z")).toEqual({ date: "2026-05-12", hour: 8 });
    expect(vorschlag("2026-05-12T05:59:00Z")).toEqual({ date: "2026-05-12", hour: 8 });
    expect(vorschlag("2026-05-12T06:00:00Z")).toEqual({ date: "2026-05-13", hour: 8 });
    // 23:30 UTC ist in Berlin schon der nächste Tag
    expect(vorschlag("2026-05-11T23:30:00Z")).toEqual({ date: "2026-05-12", hour: 8 });
  });

  it("überspringt Wochenende, bundesweite Feiertage und die des Bundeslands", () => {
    expect(vorschlag("2026-12-24T12:00:00Z")).toEqual({ date: "2026-12-28", hour: 8 });
    expect(vorschlag("2026-06-03T12:00:00Z")).toEqual({ date: "2026-06-04", hour: 8 });
    expect(vorschlag("2026-06-03T12:00:00Z", "BY")).toEqual({ date: "2026-06-05", hour: 8 });
  });
});

describe("Termin prüfen und anzeigen (#4062)", () => {
  const now = new Date("2026-05-11T20:40:00Z");

  it("verlangt eine Stunde in der Zukunft, höchstens ein Jahr voraus", () => {
    expect(sendTimeProblem("2026-05-12", 8, now)).toBeNull();
    expect(sendTimeProblem("2026-05-11", 23, now)).toBeNull();
    expect(sendTimeProblem("2026-05-11", 22, now)).toMatch(/Zukunft/);
    expect(sendTimeProblem("2027-05-11", 8, now)).toBeNull();
    expect(sendTimeProblem("2027-05-12", 8, now)).toMatch(/höchstens ein Jahr/);
    expect(sendTimeProblem("2027-03-28", 2, now)).toMatch(/Zeitumstellung/);
    expect(sendTimeProblem("2026-02-30", 8, now)).toMatch(/Datum/);
  });

  it("nennt Tag und Stunde, das Jahr nur, wenn es ein anderes ist", () => {
    expect(sendTimeLabel(berlinInstant("2026-05-12", 8)!, now)).toBe("12.05., 8 Uhr");
    expect(sendTimeLabel(berlinInstant("2027-01-04", 0)!, now)).toBe("04.01.2027, 0 Uhr");
  });
});
