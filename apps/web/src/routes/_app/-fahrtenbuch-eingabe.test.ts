import { describe, expect, it } from "vitest";
import { tripInputSchema } from "../../server/modules/fahrtenbuch/index.ts";
import { type FahrtEingabe, fahrtAusLuecke, fahrtFehler, fahrtInput, folgenDerEingabe, kmStand, lueckeVorher, neueFahrt } from "./-fahrtenbuch-eingabe.ts";

/* Formular „Fahrt eintragen“ (#1092). Alle Angaben sind erfunden. */

const HEUTE = "2026-05-20";
const FAHRZEUG = "00000000-0000-4000-8000-000000000001";
const fahrt = (e: Partial<FahrtEingabe> = {}): FahrtEingabe => ({
  ...neueFahrt({ km: 10_000, date: "2026-05-04" }, HEUTE),
  endKm: "10.080",
  destination: "Musterstadt",
  purpose: "Workshop",
  ...e,
});
const offen = (e: Partial<FahrtEingabe>) =>
  Object.entries(fahrtFehler(fahrt(e), HEUTE))
    .filter(([, fehler]) => fehler !== null)
    .map(([feld]) => feld);

describe("kmStand", () => {
  it.each([
    ["10080", 10_080],
    ["10.080", 10_080],
    [" 1.234.567 ", 1_234_567],
    ["0", 0],
  ])("liest %s", (text, km) => expect(kmStand(text)).toBe(km));

  // „10080,5“ ohne Komma gelesen wäre der zehnfache Stand
  it.each(["", "10080,5", "10.08", "-5", "abc", "99.999.999"])("liest %s nicht", (text) => expect(kmStand(text)).toBeNull());
});

describe("Fahrt eintragen", () => {
  it("beginnt am letzten Kilometerstand und heute, das Ende folgt dem Beginn", () => {
    expect(neueFahrt({ km: 10_080, date: "2026-05-04" }, HEUTE)).toMatchObject({ kind: "betrieblich", startDate: HEUTE, endDate: null, startKm: "10.080" });
    expect(neueFahrt(null, HEUTE).startKm).toBe("");
    expect(fahrtInput(FAHRZEUG, fahrt({ startDate: "2026-05-11" }))).toMatchObject({ startDate: "2026-05-11", endDate: "2026-05-11" });
  });

  it("verlangt je Art nur ihre Angaben", () => {
    const leer = { startKm: "", endKm: "", destination: " ", purpose: " ", startDate: "" };
    expect(offen({})).toEqual([]);
    expect(offen(leer)).toEqual(["startDate", "endDate", "startKm", "endKm", "destination", "purpose"]);
    expect(offen({ ...leer, kind: "privat" })).toEqual(["startDate", "endDate", "startKm", "endKm"]);
    expect(offen({ ...leer, kind: "betriebsstaette" })).toEqual(["startDate", "endDate", "startKm", "endKm"]);
    expect(offen({ ...leer, kind: "stand" })).toEqual(["startDate", "startKm"]);
  });

  it("meldet Zukunft, Ende vor Beginn und einen Endstand, der nicht höher ist", () => {
    expect(offen({ startDate: "2026-05-21" })).toEqual(["startDate", "endDate"]);
    expect(offen({ startDate: "2026-05-11", endDate: "2026-05-10" })).toEqual(["endDate"]);
    expect(offen({ endKm: "10.000" })).toEqual(["endKm"]);
  });

  it("meldet zu viele Geschäftspartner am Feld, statt erst am Server zu scheitern", () => {
    // Mehrere Kunden einer Fahrt stehen in einem Eintrag, hier zwölf mit zusammen 382 Zeichen
    const partner = Array.from({ length: 12 }, (_, i) => `Beispielkunde ${i + 10} GmbH & Co. KG`).join(", ");
    for (const wert of [partner, "x".repeat(300), "x".repeat(301)]) {
      const passt = tripInputSchema.safeParse(fahrtInput(FAHRZEUG, fahrt({ partner: wert }))).success;
      expect(offen({ partner: wert })).toEqual(passt ? [] : ["partner"]);
    }
    expect(offen({ partner, kind: "privat" })).toEqual([]);
  });

  it("schickt nur, was die Art speichert", () => {
    const voll = fahrt({ detour: "über Beispielheim", partner: " Kunde A " });
    const span = { vehicleId: FAHRZEUG, startDate: HEUTE, endDate: HEUTE, startKm: 10_000, endKm: 10_080 };
    expect(fahrtInput(FAHRZEUG, voll)).toEqual({
      kind: "betrieblich",
      ...span,
      destination: "Musterstadt",
      detour: "über Beispielheim",
      purpose: "Workshop",
      partner: "Kunde A",
    });
    expect(fahrtInput(FAHRZEUG, { ...voll, kind: "betriebsstaette" })).toEqual({ kind: "betriebsstaette", ...span, destination: "Musterstadt" });
    expect(fahrtInput(FAHRZEUG, { ...voll, kind: "privat" })).toEqual({ kind: "privat", ...span });
    expect(fahrtInput(FAHRZEUG, { ...voll, kind: "stand" })).toEqual({ kind: "stand", vehicleId: FAHRZEUG, date: HEUTE, km: 10_000 });
  });

  it("macht aus einer Lücke eine Privatfahrt", () => {
    const luecke = { startDate: "2026-05-04", endDate: "2026-05-09", startKm: 10_080, endKm: 10_100 };
    expect(fahrtInput(FAHRZEUG, fahrtAusLuecke(luecke, HEUTE))).toEqual({ kind: "privat", vehicleId: FAHRZEUG, ...luecke });
  });

  it("nennt die Kilometer, die vor der neuen Fahrt fehlen", () => {
    const last = { km: 10_000, date: "2026-05-04" };
    expect(lueckeVorher(last, fahrt({ startKm: "10.020" }))).toBe(20);
    expect(lueckeVorher(last, fahrt())).toBe(0);
    // Ein Nachtrag vor dem letzten Stand lässt hier keine Lücke
    expect(lueckeVorher(last, fahrt({ startKm: "9.000" }))).toBe(0);
    expect(lueckeVorher(null, fahrt())).toBe(0);
  });

  it("sagt vorher, was der Eintrag nach sich zieht: Lücke und später Eintrag", () => {
    const last = { km: 10_000, date: "2026-05-04" };
    expect(folgenDerEingabe(last, fahrt(), HEUTE)).toEqual([]);
    expect(folgenDerEingabe(last, fahrt({ startKm: "10.020" }), HEUTE)).toEqual([
      expect.stringMatching(/^Seit dem letzten Stand vom 04\.05\.2026 fehlen 20\s+km/),
    ]);
    // Sieben Tage nach dem Ende ist noch nicht spät; beim Kilometerstand zählt sein eigener Tag
    expect(folgenDerEingabe(last, fahrt({ startDate: "2026-05-04", endDate: "2026-05-13" }), HEUTE)).toEqual([]);
    expect(folgenDerEingabe(last, fahrt({ startDate: "2026-05-04", endDate: "2026-05-12" }), HEUTE)).toEqual([expect.stringContaining("„Spät erfasst“")]);
    expect(folgenDerEingabe(null, fahrt({ kind: "stand", startDate: "2026-05-12", endDate: HEUTE }), HEUTE)).toHaveLength(1);
  });
});
