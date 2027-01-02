import { describe, expect, it } from "vitest";
import type { Zeitraum } from "./bwa-zeitraum.ts";
import type { Rechtsform } from "./rechtsform.ts";
import { formatKm, isLateTrip, tripConflict, tripConflictFinder, tripGaps, tripLogLines, tripLogSummary, type TripSpan, type TripKind } from "./trip-log.ts";

/* Fahrtenbuch (#1092): Kilometerstände, Lücken und Anteile. Alle Fahrten sind erfunden. */

const trip = (startKm: number, endKm: number, startDate: string, endDate = startDate, kind: TripKind = "betrieblich"): TripSpan & { kind: TripKind } => ({
  kind,
  startKm,
  endKm,
  startDate,
  endDate,
});
const reading = (km: number, date: string) => trip(km, km, date, date, "stand");
const summaryOf = (entries: Parameters<typeof tripLogSummary>[0], period: Zeitraum, rechtsform: Rechtsform = "einzelunternehmen") =>
  tripLogSummary(entries, period, rechtsform);

const year = { von: "2026-01-01", bis: "2026-12-31" };

describe("tripConflict: Kilometerstände und Tage folgen aufeinander", () => {
  const entries = [reading(10_000, "2026-01-01"), trip(10_000, 10_080, "2026-01-05"), trip(10_120, 10_200, "2026-01-09")];

  it("nimmt eine Fahrt, die an die vorige anschließt, und eine, die in eine Lücke passt", () => {
    expect(tripConflict(entries, trip(10_200, 10_260, "2026-01-09"))).toBeNull();
    expect(tripConflict(entries, trip(10_080, 10_120, "2026-01-05", "2026-01-09", "privat"))).toBeNull();
  });

  it("lehnt überschneidende Kilometer ab und nennt den Eintrag", () => {
    expect(tripConflict(entries, trip(10_070, 10_090, "2026-01-06"))).toEqual({ reason: "km", entry: entries[1] });
    expect(tripConflict(entries, trip(10_100, 10_300, "2026-01-09"))).toEqual({ reason: "km", entry: entries[2] });
    // Umschließt eine vorhandene Fahrt ganz
    expect(tripConflict(entries, trip(10_000, 10_100, "2026-01-05"))).toEqual({ reason: "km", entry: entries[1] });
  });

  it("lehnt dieselbe Fahrt noch einmal ab", () => {
    expect(tripConflict(entries, trip(10_000, 10_080, "2026-01-05"))).toEqual({ reason: "km", entry: entries[1] });
  });

  it("lehnt eine Fahrt über einen eingetragenen Kilometerstand hinweg ab, ebenso einen Stand mitten in einer Fahrt", () => {
    expect(tripConflict([reading(10_000, "2026-01-01")], trip(9_990, 10_010, "2026-01-01"))?.reason).toBe("km");
    expect(tripConflict(entries, reading(10_050, "2026-01-05"))).toEqual({ reason: "km", entry: entries[1] });
  });

  it("lehnt einen höheren Kilometerstand an einem früheren Tag ab und umgekehrt", () => {
    expect(tripConflict(entries, trip(10_300, 10_350, "2026-01-08"))).toEqual({ reason: "date", entry: entries[2] });
    expect(tripConflict(entries, trip(10_080, 10_100, "2026-01-10"))).toEqual({ reason: "date", entry: entries[2] });
    // Endet erst nach dem Beginn der nächsten Fahrt
    expect(tripConflict(entries, trip(10_080, 10_100, "2026-01-06", "2026-01-10"))).toEqual({ reason: "date", entry: entries[2] });
  });

  it("nennt bei mehreren Widersprüchen zuerst einen mit denselben Kilometern, sonst den davor", () => {
    const stored = [trip(10_000, 10_080, "2026-01-20"), trip(10_100, 10_200, "2026-02-07")];
    expect(tripConflict(stored, trip(10_090, 10_150, "2026-01-04"))).toEqual({ reason: "km", entry: stored[1] });
    expect(tripConflict(stored, trip(10_080, 10_100, "2026-01-04", "2026-02-10"))).toEqual({ reason: "date", entry: stored[0] });
    expect(tripConflict(entries, trip(10_300, 10_350, "2025-12-20"))).toEqual({ reason: "date", entry: entries[2] });
    expect(tripConflict(entries, trip(9_900, 9_950, "2026-01-20"))).toEqual({ reason: "date", entry: entries[0] });
    expect(tripConflict(entries, trip(10_010, 10_190, "2026-01-05", "2026-01-09"))).toEqual({ reason: "km", entry: entries[1] });
  });

  it("nimmt denselben Kilometerstand an mehreren Tagen, solange das Fahrzeug steht", () => {
    expect(tripConflict([reading(10_000, "2026-01-01")], reading(10_000, "2026-01-31"))).toBeNull();
    expect(tripConflict([reading(10_000, "2026-01-01"), reading(10_000, "2026-01-31")], trip(9_900, 10_000, "2026-01-05"))?.reason).toBe("date");
  });

  it("prüft auch gegen Einträge in beliebiger Reihenfolge", () => {
    expect(tripConflict([...entries].reverse(), trip(10_070, 10_090, "2026-01-06"))).toEqual({ reason: "km", entry: entries[1] });
  });
});

describe("tripConflictFinder: viele Fahrten gegen dieselben Einträge", () => {
  // Die Regel in Worten: Kilometer überschneiden sich nicht, und ein höherer Stand liegt nicht an einem früheren Tag
  const fits = (a: TripSpan, b: TripSpan): boolean => {
    const first = a.endKm <= b.startKm;
    const second = b.endKm <= a.startKm;
    return (first && second) || (first && a.endDate <= b.startDate) || (second && b.endDate <= a.startDate);
  };
  /** Zufallszahlen mit festem Startwert (mulberry32), damit ein Fehler sich wiederholen lässt */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    const a = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    const b = (a + Math.imul(a ^ (a >>> 7), 61 | a)) ^ a;
    return ((b ^ (b >>> 14)) >>> 0) / 2 ** 32;
  };
  const randomTrip = (next: () => number) => {
    const pick = (size: number) => Math.floor(next() * size);
    const km = pick(12);
    const day = 1 + pick(7);
    const date = (d: number) => `2026-01-0${d}`;
    return pick(3) === 0 ? reading(km, date(day)) : trip(km, km + 1 + pick(4), date(day), date(day + pick(2)));
  };

  it("findet genau dann einen Widerspruch, wenn es einen gibt, auch wenn die Einträge einander widersprechen", () => {
    const next = random(4635);
    const found = Array.from({ length: 5_000 }, () => {
      const entries = Array.from({ length: Math.floor(next() * 7) }, () => randomTrip(next));
      const added = randomTrip(next);
      const conflict = tripConflictFinder(entries)(added);
      expect(conflict !== null, JSON.stringify({ entries, added })).toBe(entries.some((entry) => !fits(entry, added)));
      if (conflict) expect(fits(conflict.entry, added)).toBe(false);
      return conflict;
    });
    expect(found.filter((conflict) => conflict === null).length).toBeGreaterThan(500);
    expect(new Set(found.map((conflict) => conflict?.reason))).toEqual(new Set([undefined, "km", "date"]));
  });

  it("vergleicht einen Eintrag nicht mit sich selbst, aber mit einem gleichen", () => {
    const next = random(1092);
    for (const _ of Array.from({ length: 2_000 })) {
      const entries = Array.from({ length: 1 + Math.floor(next() * 7) }, () => randomTrip(next));
      const find = tripConflictFinder(entries);
      for (const added of entries) {
        const expected = entries.some((entry) => entry !== added && !fits(entry, added));
        const conflict = find(added);
        expect(conflict !== null, JSON.stringify({ entries, added })).toBe(expected);
        expect(conflict?.entry).not.toBe(added);
      }
    }
  });
});

describe("tripGaps: Kilometer ohne Eintrag", () => {
  it("findet die Lücke zwischen zwei Einträgen mit ihren Tagen", () => {
    expect(tripGaps([trip(10_120, 10_200, "2026-01-09"), trip(10_000, 10_080, "2026-01-05")], year)).toEqual([
      { startKm: 10_080, endKm: 10_120, startDate: "2026-01-05", endDate: "2026-01-09" },
    ]);
  });

  it("meldet keine bei lückenloser Folge, einem Eintrag oder keinem", () => {
    expect(tripGaps([trip(1, 5, "2026-01-05"), trip(5, 9, "2026-01-06")], year)).toEqual([]);
    expect(tripGaps([trip(1, 5, "2026-01-05")], year)).toEqual([]);
    expect(tripGaps([], year)).toEqual([]);
  });
});

describe("tripLogLines: Einträge und Lücken in einer Folge", () => {
  it("setzt die Lücke zwischen die Einträge, auch hinter einen Kilometerstand", () => {
    const entries = [trip(10_120, 10_200, "2026-01-09"), trip(10_000, 10_080, "2026-01-05"), reading(10_080, "2026-01-07")];
    const lines = tripLogLines(entries, tripGaps(entries, year));
    expect(lines.map((line) => (line.type === "gap" ? `Lücke ${line.gap.startKm}` : line.entry.kind))).toEqual([
      "betrieblich",
      "stand",
      "Lücke 10080",
      "betrieblich",
    ]);
  });
});

describe("tripLogSummary: Kilometer je Art und betrieblicher Anteil", () => {
  it("zählt Wege zur Betriebsstätte betrieblich und Kilometer ohne Aufzeichnung nicht (BMF 18.11.2009, Rn. 1)", () => {
    const summary = summaryOf(
      [
        reading(10_000, "2026-01-01"),
        trip(10_000, 10_500, "2026-01-05"),
        trip(10_500, 10_600, "2026-01-06", "2026-01-06", "betriebsstaette"),
        trip(10_600, 10_800, "2026-01-07", "2026-01-11", "privat"),
        trip(11_000, 11_000, "2026-12-31", "2026-12-31", "stand"),
      ],
      year,
    );
    expect(summary).toMatchObject({
      km: { betrieblich: 500, betriebsstaette: 100, privat: 200 },
      unrecorded: 200,
      business: 600,
      total: 1_000,
      businessShare: 6_000,
      first: { date: "2026-01-01", km: 10_000 },
      last: { date: "2026-12-31", km: 11_000 },
    });
    expect(summary.gaps).toHaveLength(1);
  });

  it("zählt Wege in GmbH und UG nicht betrieblich: 7.000 von 20.000 km sind privat (UStAE 15.23 Abs. 11 Nr. 2, Beispiel 2)", () => {
    const entries = [
      trip(0, 13_000, "2026-03-31"),
      trip(13_000, 16_600, "2026-06-30", "2026-06-30", "betriebsstaette"),
      trip(16_600, 20_000, "2026-09-30", "2026-09-30", "privat"),
    ];
    for (const rechtsform of ["gmbh", "ug"] as const)
      expect(summaryOf(entries, year, rechtsform)).toMatchObject({ business: 13_000, total: 20_000, businessShare: 6_500, commuteIsBusiness: false });
    for (const rechtsform of ["einzelunternehmen", "ek", "gbr"] as const)
      expect(summaryOf(entries, year, rechtsform)).toMatchObject({ business: 16_600, total: 20_000, businessShare: 8_300, commuteIsBusiness: true });
  });

  it("nennt keinen Anteil ohne Kilometer", () => {
    expect(summaryOf([], year)).toMatchObject({ total: 0, businessShare: null, first: null, last: null, gaps: [] });
    expect(summaryOf([reading(10_000, "2026-01-01")], year)).toMatchObject({ total: 0, businessShare: null });
  });

  it("nennt den ersten und letzten Eintrag, wenn sie den Zeitraum nicht abdecken", () => {
    const coverage = (...entries: (TripSpan & { kind: TripKind })[]) => summaryOf(entries, year).coverage;
    expect(coverage(trip(0, 100, "2026-11-02"), trip(100, 200, "2026-12-20"))).toEqual({ startsLate: "2026-11-02", endsEarly: "2026-12-20" });
    expect(coverage(reading(0, "2026-01-01"), reading(200, "2026-12-31"))).toEqual({ startsLate: null, endsEarly: null });
    // Einträge außerhalb zählen mit: Was dazwischen fehlt, steht schon als Lücke da
    expect(coverage(trip(0, 100, "2025-12-20"), trip(100, 200, "2026-05-04"), trip(300, 400, "2027-01-05"))).toEqual({ startsLate: null, endsEarly: null });
    expect(coverage()).toEqual({ startsLate: null, endsEarly: null });
  });

  it("rundet den Anteil nicht über 50 %, wenn er es nicht ist", () => {
    // 5.000 von 10.001 km sind 49,995 %
    const summary = summaryOf([trip(0, 5_000, "2026-01-05"), trip(5_000, 10_001, "2026-01-06", "2026-01-06", "privat")], year);
    expect(summary.businessShare).toBe(4_999);
    expect(summary.moreThanHalf).toBe(false);
    // Genau die Hälfte ist nicht mehr als die Hälfte (§ 6 Abs. 1 Nr. 4 Satz 2 EStG)
    expect(summaryOf([trip(0, 50, "2026-01-05"), trip(50, 100, "2026-01-06", "2026-01-06", "privat")], year).moreThanHalf).toBe(false);
    expect(summaryOf([trip(0, 51, "2026-01-05"), trip(51, 101, "2026-01-06", "2026-01-06", "privat")], year).moreThanHalf).toBe(true);
  });

  it("zählt eine Fahrt über den Jahreswechsel im Jahr ihres Beginns", () => {
    const entries = [trip(10_000, 10_300, "2026-12-30", "2027-01-02")];
    expect(summaryOf(entries, year).total).toBe(300);
    expect(summaryOf(entries, { von: "2027-01-01", bis: "2027-12-31" }).total).toBe(0);
  });

  describe("Lücke am Rand des Zeitraums", () => {
    const next = { von: "2027-01-01", bis: "2027-12-31" };
    const unrecorded = (entries: readonly (TripSpan & { kind: TripKind })[]) => [summaryOf(entries, year).unrecorded, summaryOf(entries, next).unrecorded];

    it("zählt in beiden Jahren ganz, wenn ein Kilometerstand am Jahresende fehlt", () => {
      expect(unrecorded([trip(0, 100, "2026-12-10"), trip(300, 400, "2027-01-20")])).toEqual([200, 200]);
    });

    it("zählt mit einem Kilometerstand am 31.12. oder 1.1. nur im richtigen Jahr", () => {
      expect(unrecorded([trip(0, 100, "2026-12-10"), reading(250, "2026-12-31"), trip(300, 400, "2027-01-20")])).toEqual([150, 50]);
      expect(unrecorded([trip(0, 100, "2026-12-10"), reading(250, "2027-01-01"), trip(300, 400, "2027-01-20")])).toEqual([150, 50]);
    });

    it("zählt am Tag einer Fahrt mit, weil davor oder danach noch gefahren sein kann", () => {
      expect(unrecorded([trip(0, 100, "2026-12-31"), trip(400, 500, "2027-01-10")])).toEqual([300, 300]);
      expect(unrecorded([trip(0, 100, "2026-12-20"), trip(400, 500, "2027-01-01")])).toEqual([300, 300]);
      expect(summaryOf([trip(0, 100, "2026-12-31"), trip(400, 500, "2027-01-10")], year)).toMatchObject({ businessShare: 2_500, moreThanHalf: false });
      expect(unrecorded([reading(100, "2026-12-31"), trip(400, 500, "2027-01-01")])).toEqual([0, 300]);
      expect(unrecorded([trip(0, 100, "2026-12-31"), reading(400, "2027-01-01")])).toEqual([300, 0]);
    });

    it("geht zwischen zwei Einträgen an Silvester oder an Silvester und Neujahr nicht verloren", () => {
      expect(unrecorded([reading(100, "2026-12-31"), reading(120, "2027-01-01")])).toEqual([20, 20]);
      expect(unrecorded([trip(0, 100, "2026-12-31"), trip(120, 200, "2026-12-31")])).toEqual([20, 0]);
      expect(unrecorded([trip(0, 100, "2026-12-31"), trip(120, 200, "2027-01-01")])).toEqual([20, 20]);
    });
  });
});

describe("isLateTrip: spät eingetragen", () => {
  it("gilt ab dem achten Tag nach dem Ende der Fahrt", () => {
    expect(isLateTrip({ endDate: "2026-05-04", recordedOn: "2026-05-04" })).toBe(false);
    expect(isLateTrip({ endDate: "2026-05-04", recordedOn: "2026-05-11" })).toBe(false);
    expect(isLateTrip({ endDate: "2026-05-04", recordedOn: "2026-05-12" })).toBe(true);
  });
});

it("schreibt Kilometer mit Tausenderpunkt", () => {
  expect(formatKm(10_080)).toBe("10.080\u00a0km");
});
