import { describe, expect, it } from "vitest";
import { uebergangsgewinn } from "./gewinnermittlungswechsel.ts";

describe("Übergangsgewinn nach R 4.6 EStR (#418)", () => {
  const korrekturen = [
    { bezeichnung: "Warenbestand", betrag: 100_001 },
    { bezeichnung: "Erhaltene Anzahlung", betrag: -10_000 },
  ];
  it("verrechnet Zu- und Abrechnungen getrennt vom Eröffnungskapital", () => {
    expect(uebergangsgewinn(korrekturen)).toBe(90_001);
    expect(uebergangsgewinn([])).toBe(0);
  });
  it("weist auch einen Verlust als vollständige Korrektur aus", () => {
    expect(uebergangsgewinn([{ betrag: -100_001 }])).toBe(-100_001);
  });
});
