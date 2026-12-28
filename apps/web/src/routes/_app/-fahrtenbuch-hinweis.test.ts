import { type TripLogSummary, tripLogSummary } from "@haben/core";
import { describe, expect, it } from "vitest";
import { anteilHinweis } from "./-fahrtenbuch-hinweis.ts";

/** Auswertung mit `business` betrieblichen von 100 gefahrenen Kilometern */
const summary = (business: number): TripLogSummary =>
  tripLogSummary(
    [
      { id: "a", kind: "betrieblich", startKm: 0, endKm: business },
      { id: "b", kind: "privat", startKm: business, endKm: 100 },
    ].map((e) => ({
      ...e,
      kind: e.kind as "betrieblich" | "privat",
      startDate: "2026-05-04",
      endDate: "2026-05-04",
      destination: "",
      detour: "",
      purpose: "",
      partner: "",
      recordedOn: "2026-05-04",
      reversedOn: null,
    })),
    { von: "2026-01-01", bis: "2026-12-31" },
    "einzelunternehmen",
  );

describe("Hinweis zum betrieblichen Anteil (#1092)", () => {
  it("privates Fahrzeug: erst über der Hälfte gehört es zum Betrieb", () => {
    expect(anteilHinweis("privat", summary(51), "einzelunternehmen")).toContain("steuerlich zum Betrieb");
    expect(anteilHinweis("privat", summary(50), "einzelunternehmen")).toBeNull();
  });

  it("betriebliches Fahrzeug: bis zur Hälfte gilt die 1-%-Regel nicht", () => {
    expect(anteilHinweis("betrieblich", summary(50), "einzelunternehmen")).toContain("1-%-Regel");
    expect(anteilHinweis("betrieblich", summary(51), "gbr")).toBeNull();
  });

  it("schweigt ohne Kilometer und bei GmbH und UG, dort gibt es keine Entnahme", () => {
    const leer = tripLogSummary([], { von: "2026-01-01", bis: "2026-12-31" }, "einzelunternehmen");
    expect(anteilHinweis("betrieblich", leer, "einzelunternehmen")).toBeNull();
    expect(anteilHinweis("privat", summary(80), "gmbh")).toBeNull();
    expect(anteilHinweis("betrieblich", summary(20), "ug")).toBeNull();
  });
});
