import { describe, expect, it } from "vitest";
import { fahrtenbuchDateiAdresse, fahrtenbuchSucheAusAbfrage, fahrtenbuchWahl } from "./fahrtenbuch.ts";

const FAHRZEUG = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-05-15T10:00:00Z");

describe("Auswahl des Fahrtenbuchs in der Adresse (#1092)", () => {
  it("zeigt ohne Angabe das laufende Wirtschaftsjahr", () => {
    expect(fahrtenbuchWahl({}, 1, NOW)).toEqual({ jahr: 2026, art: "jahr", zeitraum: { von: "2026-01-01", bis: "2026-12-31" } });
    expect(fahrtenbuchWahl({}, 7, NOW).zeitraum).toEqual({ von: "2025-07-01", bis: "2026-06-30" });
  });

  it.each([
    { jahr: 2026, zeitraum: "q2" },
    { jahr: 2026, zeitraum: "frei", von: "2026-02-15", bis: "2026-05-14" },
  ])("der Download hat dieselbe Auswahl wie die Seite: $zeitraum", (suche) => {
    const wahl = fahrtenbuchWahl(suche, 1, NOW);
    const adresse = new URL(fahrtenbuchDateiAdresse("pdf", FAHRZEUG, wahl), "http://haben.test");
    expect(adresse.pathname).toBe("/api/fahrtenbuch/pdf");
    const gelesen = fahrtenbuchSucheAusAbfrage(adresse.searchParams);
    expect(gelesen?.fahrzeug).toBe(FAHRZEUG);
    expect(fahrtenbuchWahl(gelesen!, 1, NOW)).toEqual(wahl);
  });

  it.each(["", "fahrzeug=1", `fahrzeug=${FAHRZEUG}&jahr=1`, `fahrzeug=${FAHRZEUG}&zeitraum=woche`])("lehnt eine fremde Abfrage ab: %s", (abfrage) => {
    expect(fahrtenbuchSucheAusAbfrage(new URLSearchParams(abfrage))).toBeNull();
  });
});
