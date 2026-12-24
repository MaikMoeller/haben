import { describe, expect, it } from "vitest";
import { auszugKandidatenZeitraum, auszugSaldenPruefung, imAuszugZeitraum } from "./kontoauszug.ts";
import type { Cents } from "./money.ts";

const c = (cent: number): Cents => cent;

describe("Saldenprüfung eines Kontoauszugs (#2546)", () => {
  it("rechnet Anfangssaldo plus Umsätze gegen den Endsaldo", () => {
    // 1.000,00 + 1.190,00 − 45,90 = 2.144,10
    const salden = { anfang: c(100_000), ende: c(214_410), betraege: [c(119_000), c(-4_590)], vorgaengerEnde: null };
    expect(auszugSaldenPruefung(salden)).toEqual({ differenzEnde: null, differenzAnfang: null });
  });

  it("nennt die Differenz, wenn ein Umsatz fehlt", () => {
    const salden = { anfang: c(100_000), ende: c(214_410), betraege: [c(119_000)], vorgaengerEnde: null };
    expect(auszugSaldenPruefung(salden).differenzEnde).toBe(4_590);
  });

  it("vergleicht den Anfangssaldo mit dem Ende des Auszugs davor", () => {
    const salden = { anfang: c(100_000), ende: null, betraege: [], vorgaengerEnde: c(99_999) };
    expect(auszugSaldenPruefung(salden)).toEqual({ differenzEnde: null, differenzAnfang: 1 });
  });

  it("prüft nicht, was fehlt", () => {
    const salden = { anfang: null, ende: c(1), betraege: [c(2)], vorgaengerEnde: c(3) };
    expect(auszugSaldenPruefung(salden)).toEqual({ differenzEnde: null, differenzAnfang: null });
  });
});

describe("Zeitraum eines Kontoauszugs (#2546)", () => {
  const zeitraum = { von: "2026-03-01", bis: "2026-03-31" };

  it("zählt die Randtage mit", () => {
    expect(["2026-02-28", "2026-03-01", "2026-03-31", "2026-04-01"].map((tag) => imAuszugZeitraum(tag, zeitraum))).toEqual([false, true, true, false]);
  });

  it("bietet Umsätze bis zehn Tage davor und danach an", () => {
    expect(auszugKandidatenZeitraum(zeitraum)).toEqual({ von: "2026-02-19", bis: "2026-04-10" });
  });
});
