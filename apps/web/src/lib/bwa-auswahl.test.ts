import { describe, expect, it } from "vitest";
import { auswahl, bwaJahr, bwaExportAdresse, bwaSucheAusAbfrage } from "./bwa-auswahl.ts";

/* Auswahl der BWA für Seite und Export (#1635): dieselbe Adresse ergibt denselben Zeitraum */

describe("Adresse des Exports", () => {
  const maerz = auswahl({ jahr: 2026, zeitraum: "m3", vergleich: "keiner" }, 1);

  it("Jahr, Zeitraum und Vergleich immer, von–bis nur beim freien Zeitraum, leere Zeilen nur gewählt", () => {
    expect(bwaExportAdresse("csv", maerz, false)).toBe("/api/auswertungen/bwa/csv?jahr=2026&zeitraum=m3&vergleich=keiner");
    expect(bwaExportAdresse("pdf", maerz, true)).toBe("/api/auswertungen/bwa/pdf?jahr=2026&zeitraum=m3&vergleich=keiner&leer=1");
    const frei = auswahl({ jahr: 2026, zeitraum: "frei", von: "2026-01-15", bis: "2026-02-10" }, 1);
    expect(bwaExportAdresse("csv", frei, false)).toBe("/api/auswertungen/bwa/csv?jahr=2026&zeitraum=frei&vergleich=vorjahr&von=2026-01-15&bis=2026-02-10");
  });

  it("die Abfrage ergibt dieselbe Auswahl wie die Seite; die aufgeklappte Zeile zählt nicht", () => {
    for (const [wahl, leer] of [
      [maerz, false],
      [auswahl({ jahr: 2025, zeitraum: "q4", vergleich: "vorperiode" }, 1), true],
      [auswahl({ jahr: 2026, zeitraum: "frei", von: "2026-01-15", bis: "2026-02-10", vergleich: "vorjahr" }, 1), false],
      [auswahl({ jahr: 2024, zeitraum: "jahr" }, 1), true],
    ] as const) {
      const abfrage = new URL(bwaExportAdresse("pdf", wahl, leer), "http://localhost").searchParams;
      abfrage.set("zeile", "erloese");
      const suche = bwaSucheAusAbfrage(abfrage);
      expect(suche && auswahl(suche, 1)).toEqual(wahl);
      expect(suche?.leer === 1).toBe(leer);
      expect(suche).not.toHaveProperty("zeile");
    }
  });

  it("Wirtschaftsjahr ab Oktober (#2880): Monate und Quartale im Jahr, ohne Angabe der laufende Monat im laufenden Jahr", () => {
    expect(auswahl({ jahr: 2026, zeitraum: "m11" }, 10).zeitraum).toEqual({ von: "2025-11-01", bis: "2025-11-30" });
    expect(auswahl({ jahr: 2026, zeitraum: "q1" }, 10).zeitraum).toEqual({ von: "2025-10-01", bis: "2025-12-31" });
    expect(auswahl({ jahr: 2026, zeitraum: "jahr" }, 10).zeitraum).toEqual({ von: "2025-10-01", bis: "2026-09-30" });
    // Am 15.11.2026 läuft das Jahr 2027: November 2026, nicht November 2025
    expect(auswahl({}, 10, new Date("2026-11-15T12:00:00Z"))).toMatchObject({ jahr: 2027, art: "m11", zeitraum: { von: "2026-11-01", bis: "2026-11-30" } });
    expect(bwaJahr("2026-10-01", 10)).toBe(2027);
    expect(bwaJahr("2026-09-30", 10)).toBe(2026);
  });

  it("eine Abfrage, die nicht passt, ergibt null", () => {
    expect(bwaSucheAusAbfrage(new URLSearchParams("jahr=zweitausend"))).toBeNull();
    expect(bwaSucheAusAbfrage(new URLSearchParams("zeitraum=woche"))).toBeNull();
    expect(bwaSucheAusAbfrage(new URLSearchParams("leer=2"))).toBeNull();
    expect(bwaSucheAusAbfrage(new URLSearchParams("jahr=1990"))).toBeNull();
  });
});
