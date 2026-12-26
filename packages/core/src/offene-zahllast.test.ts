import { describe, expect, it } from "vitest";
import { offeneZahllast } from "./offene-zahllast.ts";
import { dueDate, lastMonthOfPeriod, type VatPeriod } from "./period.ts";
import { type FiledVatReturn, vatPosten, vatPostenStand } from "./ustva-posten.ts";
import { latestEndedPeriod, type VatFrequency } from "./voranmeldungszeitraum.ts";

/*
 * Offene Umsatzsteuer der Übersicht und der Steuer-Rücklage (#1629), monatlich und vierteljährlich, mit und ohne
 * Dauerfristverlängerung: Die Dauerfrist verschiebt nur die Fälligkeit, nicht den Betrag.
 */

const LEER = { posten: [], zeitraum: { year: 2026, month: 10 }, status: null, voranmeldungenAb: "2026-01", berechnet: 0, gezahlt: 0 } as const;

describe("offeneZahllast", () => {
  describe.each<{ frequency: VatFrequency; vorher: VatPeriod; zuletzt: VatPeriod }>([
    { frequency: "monatlich", vorher: { year: 2026, month: 9 }, zuletzt: { year: 2026, month: 10 } },
    { frequency: "vierteljaehrlich", vorher: { year: 2026, month: 42 }, zuletzt: { year: 2026, month: 43 } },
  ])("$frequency", ({ frequency, vorher, zuletzt }) => {
    it.each([false, true])("Dauerfrist %s: offene Posten und der abgelaufene Zeitraum, nach der Abgabe nur noch die Posten", (dauerfrist) => {
      expect(latestEndedPeriod([{ year: 2026, fromMonth: 1, frequency }], { year: 2026, month: 11 })).toEqual(zuletzt);
      const abgegeben = (id: string, period: VatPeriod, kz83: number): FiledVatReturn => ({
        id,
        ...period,
        kz83,
        correctsId: null,
        abgabeTag: `2026-${String(lastMonthOfPeriod(period).month + 1).padStart(2, "0")}-05`,
      });
      const stand = (returns: FiledVatReturn[]) =>
        vatPostenStand(
          vatPosten(returns, (p) => dueDate(p, "BY", dauerfrist)),
          [{ id: "z", vatReturnId: "vorher", amount: -40_000, bookingDate: "2026-11-02" }],
        ).posten;

      const vorAbgabe = stand([abgegeben("vorher", vorher, 100_000)]);
      expect(offeneZahllast({ ...LEER, zeitraum: zuletzt, posten: vorAbgabe, berechnet: 76_000 })).toMatchObject({
        offen: 60_000 + 76_000,
        zeitraumOffen: 76_000,
      });
      expect(offeneZahllast({ ...LEER, zeitraum: zuletzt, status: "draft", posten: vorAbgabe, berechnet: 76_000 }).offen).toBe(60_000 + 76_000);

      const nachAbgabe = stand([abgegeben("vorher", vorher, 100_000), abgegeben("zuletzt", zuletzt, 76_000)]);
      expect(offeneZahllast({ ...LEER, zeitraum: zuletzt, status: "sent", posten: nachAbgabe, berechnet: 76_000 })).toEqual({
        abgegeben: true,
        vorStart: false,
        offen: 60_000 + 76_000,
        zeitraumOffen: 0,
        fruehereOffen: [],
      });
    });
  });

  it("eine Erstattung mindert weder andere Posten noch den Zeitraum ohne Abgabe", () => {
    expect(offeneZahllast({ ...LEER, posten: [{ offen: -30_000 }, { offen: 19_000 }], berechnet: 7_600 }).offen).toBe(26_600);
    expect(offeneZahllast({ ...LEER, posten: [{ offen: 19_000 }], berechnet: -50_000 }).offen).toBe(19_000);
  });

  it("zieht Zahlungen ohne Bezug nur vom Zeitraum ohne Abgabe ab, höchstens bis 0 €", () => {
    expect(offeneZahllast({ ...LEER, posten: [{ offen: 19_000 }], berechnet: 7_600, gezahlt: 5_000 }).offen).toBe(21_600);
    expect(offeneZahllast({ ...LEER, posten: [{ offen: 19_000 }], berechnet: 7_600, gezahlt: 9_000 }).offen).toBe(19_000);
  });

  describe("frühere Zeiträume ohne Abgabe", () => {
    const september = { berechnet: 95_000, gezahlt: 0 };
    const oktober = { ...LEER, berechnet: 38_000 };

    it("zählen mit, solange ihre Voranmeldung fehlt, auch wenn der letzte Zeitraum abgegeben ist", () => {
      expect(offeneZahllast({ ...oktober, fruehere: [{ berechnet: 19_000, gezahlt: 0 }, september] }).offen).toBe(152_000);
      expect(offeneZahllast({ ...oktober, status: "sent", posten: [{ offen: 38_000 }], fruehere: [september] }).offen).toBe(133_000);
    });

    it("eine Erstattung mindert keinen anderen Zeitraum, das Geld ist noch nicht da", () => {
      expect(offeneZahllast({ ...oktober, fruehere: [{ berechnet: -50_000, gezahlt: 0 }] }).offen).toBe(38_000);
      expect(offeneZahllast({ ...oktober, berechnet: -50_000, fruehere: [september] }).offen).toBe(95_000);
    });

    // § 225 Abs. 2 AO: ohne Bestimmung die älteste Schuld zuerst
    it.each([
      ["nach dem Oktober gezahlt: zuerst der September, der Rest für den Oktober", 0, 100_000, 33_000],
      ["nach dem September gezahlt: zu viel mindert den Oktober nicht, der noch lief", 100_000, 0, 38_000],
      ["der September zum Teil, danach der Rest", 40_000, 55_000, 38_000],
      ["mehr als alles", 0, 200_000, 0],
    ])("Zahlung ohne Bezug, %s", (_, vorOktoberEnde, danach, offen) => {
      expect(offeneZahllast({ ...oktober, gezahlt: danach, fruehere: [{ ...september, gezahlt: vorOktoberEnde }] }).offen).toBe(offen);
    });

    it("eine Zahlung nach dem Ende eines schon abgegebenen Zeitraums mindert den früheren", () => {
      expect(offeneZahllast({ ...oktober, status: "sent", gezahlt: 60_000, fruehere: [september] }).offen).toBe(35_000);
    });

    it("nennt die früheren Zeiträume, von denen noch etwas offen ist", () => {
      const august = { berechnet: 19_000, gezahlt: 0, name: "August" };
      const juli = { berechnet: 0, gezahlt: 0, name: "Juli" };
      const { fruehereOffen } = offeneZahllast({ ...oktober, fruehere: [juli, august, { ...september, gezahlt: 40_000, name: "September" }] });
      // Die 400 € decken den August ganz und den September zum Teil
      expect(fruehereOffen.map((z) => z.name)).toEqual(["September"]);
    });
  });

  it("eine Berichtigung im Entwurf zählt nur mit dem, was zur abgegebenen Voranmeldung dazukommt", () => {
    const berichtigung = { ...LEER, status: "draft", berechnet: 20_900, angemeldet: 19_000 } as const;
    // Die abgegebene ist bezahlt, danach noch offen
    expect(offeneZahllast(berichtigung).offen).toBe(1_900);
    expect(offeneZahllast({ ...berichtigung, posten: [{ offen: 19_000 }] }).offen).toBe(20_900);
    expect(offeneZahllast({ ...berichtigung, berechnet: 15_000 }).offen).toBe(0);
  });

  it("ein Zeitraum vor der ersten Voranmeldung aus Haben zählt nicht, offene Posten und ein Entwurf schon", () => {
    const vorher = { ...LEER, voranmeldungenAb: "2026-11", posten: [{ offen: 1_900 }], berechnet: 7_600 };
    expect(offeneZahllast(vorher)).toEqual({ abgegeben: false, vorStart: true, offen: 1_900, zeitraumOffen: 0, fruehereOffen: [] });
    expect(offeneZahllast({ ...vorher, status: "draft" })).toEqual({
      abgegeben: false,
      vorStart: false,
      offen: 9_500,
      zeitraumOffen: 7_600,
      fruehereOffen: [],
    });
    // Ein Quartal zählt mit seinem letzten Monat
    expect(offeneZahllast({ ...vorher, zeitraum: { year: 2026, month: 43 }, voranmeldungenAb: "2026-09" }).vorStart).toBe(false);
  });
});
