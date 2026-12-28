import { describe, expect, it } from "vitest";
import { dunningAmounts, lateInterest } from "./dunning.ts";
import {
  anWerktagen,
  fehlendeRaten,
  hoechstensRaten,
  naechsteRate,
  type Ratenplan,
  ratenProblem,
  ratenStand,
  ratenVorschlag,
  summeOffen,
} from "./ratenzahlung.ts";

const TERMINE = ["2027-01-01", "2027-02-01", "2027-03-01", "2027-04-01", "2027-05-01", "2027-06-01"];
const plan = (felder: Partial<Ratenplan> = {}): Ratenplan => ({
  installments: TERMINE.map((dueDate) => ({ dueDate, amount: 40_000 })),
  agreedOn: "2026-12-20",
  calledOn: null,
  ...felder,
});

describe("Raten vorschlagen (#4065)", () => {
  it("teilt nach Anzahl, die Rundung steckt in der letzten Rate", () => {
    const raten = ratenVorschlag({ open: 100_000, anzahl: 3, ersterTermin: "2027-01-31", abstand: "monat" });
    expect(raten).toEqual([
      { dueDate: "2027-01-31", amount: 33_333 },
      { dueDate: "2027-02-28", amount: 33_333 },
      { dueDate: "2027-03-31", amount: 33_334 },
    ]);
  });

  it("teilt nach Betrag, die letzte Rate ist der Rest", () => {
    expect(ratenVorschlag({ open: 100_000, betrag: 30_000, ersterTermin: "2027-01-04", abstand: "woche" })).toEqual([
      { dueDate: "2027-01-04", amount: 30_000 },
      { dueDate: "2027-01-11", amount: 30_000 },
      { dueDate: "2027-01-18", amount: 30_000 },
      { dueDate: "2027-01-25", amount: 10_000 },
    ]);
    expect(ratenVorschlag({ open: 240_000, betrag: 40_000, ersterTermin: "2027-01-01", abstand: "monat" })).toEqual(plan().installments);
  });

  it.each([1, 2, 7, 59, 60])("ergibt bei %i Raten immer genau den offenen Betrag, keine Rate ist leer", (anzahl) => {
    for (const open of [60, 61, 100_001, 999_999]) {
      const raten = ratenVorschlag({ open, anzahl, ersterTermin: "2027-01-31", abstand: "zwei_wochen" });
      expect(raten).toHaveLength(anzahl);
      expect(raten.reduce((summe, r) => summe + r.amount, 0)).toBe(open);
      expect(raten.every((r) => r.amount > 0)).toBe(true);
    }
  });

  it("schlägt vierteljährlich ohne Verschiebung am Monatsende vor", () => {
    const raten = ratenVorschlag({ open: 90_000, anzahl: 3, ersterTermin: "2026-11-30", abstand: "quartal" });
    expect(raten.map((r) => r.dueDate)).toEqual(["2026-11-30", "2027-02-28", "2027-05-30"]);
  });

  it("legt Termine an Wochenenden und Feiertagen des Bundeslands auf den nächsten Werktag (§ 193 BGB)", () => {
    const raten = ["2026-10-31", "2026-11-01", "2027-01-01", "2027-01-05"].map((dueDate) => ({ dueDate, amount: 100 }));
    const termine = (land: "BY" | null) => anWerktagen(raten, land).map((r) => r.dueDate);
    expect(termine("BY")).toEqual(["2026-11-02", "2026-11-02", "2027-01-04", "2027-01-05"]);
    expect(termine(null)).toEqual(["2026-11-02", "2026-11-02", "2027-01-04", "2027-01-05"]);
    expect(anWerktagen([{ dueDate: "2027-11-01", amount: 100 }], "BY")).toEqual([{ dueDate: "2027-11-02", amount: 100 }]);
    expect(anWerktagen([{ dueDate: "2027-11-01", amount: 100 }], "BE")).toEqual([{ dueDate: "2027-11-01", amount: 100 }]);
  });

  it("schlägt nichts vor, wenn sich der Betrag so nicht teilen lässt", () => {
    expect(ratenVorschlag({ open: 5, anzahl: 6, ersterTermin: "2027-01-01", abstand: "monat" })).toEqual([]);
    expect(ratenVorschlag({ open: 5, anzahl: 2, ersterTermin: "2027-01-01", abstand: "monat" }).map((r) => r.amount)).toEqual([2, 3]);
    expect([100_000, 5, 1].map(hoechstensRaten)).toEqual([60, 5, 1]);
    expect(ratenVorschlag({ open: 100_000, betrag: 0, ersterTermin: "2027-01-01", abstand: "monat" })).toEqual([]);
    expect(ratenVorschlag({ open: 100_000, betrag: 10, ersterTermin: "2027-01-01", abstand: "monat" })).toEqual([]);
  });
});

describe("Raten prüfen (#4065)", () => {
  const { installments } = plan();
  const problem = (raten = installments, open = 240_000, today = "2026-12-20") => ratenProblem(raten, open, today);

  it("nimmt Raten an, die zusammen den offenen Betrag ergeben, auch ungleiche", () => {
    expect(problem()).toBeNull();
    expect(
      problem([
        { dueDate: "2026-12-20", amount: 200_000 },
        { dueDate: "2027-01-07", amount: 40_000 },
      ]),
    ).toBeNull();
  });

  it("nennt beide Beträge, wenn die Summe nicht stimmt", () => {
    expect(problem(installments, 250_000)).toBe("Die Raten ergeben zusammen 2.400,00\u00a0€, offen sind 2.500,00\u00a0€.");
  });

  it("verlangt mindestens zwei Raten, Beträge über null und Termine der Reihe nach ab heute", () => {
    expect(problem([{ dueDate: "2027-01-01", amount: 240_000 }])).toContain("mindestens zwei Raten");
    expect(
      problem([
        { dueDate: "2027-01-01", amount: 240_000 },
        { dueDate: "2027-02-01", amount: 0 },
      ]),
    ).toContain("Rate 2");
    expect(
      problem([
        { dueDate: "2027-02-01", amount: 200_000 },
        { dueDate: "2027-02-01", amount: 40_000 },
      ]),
    ).toContain("Rate 2");
    expect(problem(installments, 240_000, "2027-01-02")).toContain("Vergangenheit");
  });
});

describe("Stand der Raten (#4065)", () => {
  const offen = (open: number, p = plan()) => ratenStand(p, open).map((r) => r.open);

  it("füllt die Raten der Reihe nach", () => {
    expect(offen(240_000)).toEqual([40_000, 40_000, 40_000, 40_000, 40_000, 40_000]);
    expect(offen(200_000)).toEqual([0, 40_000, 40_000, 40_000, 40_000, 40_000]);
    expect(offen(130_000)).toEqual([0, 0, 10_000, 40_000, 40_000, 40_000]);
    expect(offen(0)).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it("legt, was nach einer zurückgenommenen Zahlung zusätzlich offen ist, auf die erste Rate", () => {
    expect(offen(250_000)).toEqual([50_000, 40_000, 40_000, 40_000, 40_000, 40_000]);
    for (const open of [1, 39_999, 40_001, 239_999, 260_000]) expect(summeOffen(ratenStand(plan(), open))).toBe(open);
  });

  it("nennt die erste Rate, an der noch etwas fehlt", () => {
    expect(naechsteRate(ratenStand(plan(), 200_000))).toEqual({ nr: 2, dueDate: "2027-02-01", vereinbart: "2027-02-01", amount: 40_000, open: 40_000 });
    expect(naechsteRate(ratenStand(plan(), 0))).toBeNull();
  });

  it("zählt nur, was bis heute an Raten fehlt; am Termin selbst fehlt noch nichts", () => {
    const stand = ratenStand(plan(), 210_000);
    expect(fehlendeRaten(stand, "2027-01-01")).toEqual([]);
    expect(fehlendeRaten(stand, "2027-01-02").map((r) => [r.nr, r.open])).toEqual([[1, 10_000]]);
    expect(summeOffen(fehlendeRaten(stand, "2027-03-02"))).toBe(90_000);
  });

  it("macht mit „Rest fällig stellen“ alles Spätere an dem Tag fällig, Früheres behält seinen Termin", () => {
    const stand = ratenStand(plan({ calledOn: "2027-02-15" }), 240_000);
    expect(stand.map((r) => r.dueDate)).toEqual(["2027-01-01", "2027-02-01", "2027-02-15", "2027-02-15", "2027-02-15", "2027-02-15"]);
    expect(summeOffen(fehlendeRaten(stand, "2027-02-15"))).toBe(80_000);
    expect(summeOffen(fehlendeRaten(stand, "2027-02-16"))).toBe(240_000);
  });
});

describe("Mahnbeträge mit Raten (#4065)", () => {
  it("rechnet Verzugszinsen je Rate ab deren Termin", () => {
    const raten = fehlendeRaten(ratenStand(plan(), 240_000), "2027-03-04");
    const mahnung = dunningAmounts({
      open: summeOffen(raten),
      dueDate: raten[0]!.dueDate,
      date: "2027-03-04",
      fee: 250,
      flatFee: false,
      interestRate: 1_027,
      raten,
    });
    const erwartet = lateInterest(40_000, 1_027, 62) + lateInterest(40_000, 1_027, 31) + lateInterest(40_000, 1_027, 3);
    expect(mahnung).toMatchObject({ open: 120_000, interest: erwartet, interestDays: 62, total: 120_000 + 250 + erwartet });
  });

  it("verzinst nach „Rest fällig stellen“ die späteren Raten erst ab dem vereinbarten Termin (§ 286 Abs. 2 Nr. 1 BGB)", () => {
    const zinsen = (raten: ReturnType<typeof fehlendeRaten>, date: string) =>
      dunningAmounts({ open: summeOffen(raten), dueDate: raten[0]!.dueDate, date, fee: 0, flatFee: false, interestRate: 1_027, raten });
    const faelligGestellt = fehlendeRaten(ratenStand(plan({ calledOn: "2027-02-10" }), 240_000), "2027-02-20");
    // Gefordert ist alles, verzinst nur, was am 01.01. und am 01.02. verpasst wurde
    expect(zinsen(faelligGestellt, "2027-02-20")).toMatchObject({
      open: 240_000,
      interest: lateInterest(40_000, 1_027, 50) + lateInterest(40_000, 1_027, 19),
      interestDays: 50,
    });
    // Vor dem ersten Termin fällig gestellt: noch gar keine Zinsen
    const vorher = fehlendeRaten(ratenStand(plan({ calledOn: "2026-12-22" }), 240_000), "2026-12-28");
    expect(zinsen(vorher, "2026-12-28")).toMatchObject({ open: 240_000, interest: 0, interestDays: 0 });
  });
});
