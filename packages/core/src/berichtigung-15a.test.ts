import { describe, expect, it } from "vitest";
import { berichtigung15aSummen, kz64InWorten } from "./berichtigung-15a.ts";

describe("Berichtigung nach § 15a (#3144)", () => {
  it("summiert je Richtung über die drei Arten (Kz 357 und 359)", () => {
    const b = {
      grundstueckeAbziehbar: 100,
      grundstueckeZurueck: 2_000,
      andereAbziehbar: 30,
      andereZurueck: 0,
      einmaligAbziehbar: 4,
      einmaligZurueck: 500,
      gruende: [],
    };
    expect(berichtigung15aSummen(b)).toEqual({ abziehbar: 134, zurueck: 2_500 });
    expect(berichtigung15aSummen(null)).toEqual({ abziehbar: 0, zurueck: 0 });
  });

  // Die Kz 64 trägt die Richtung im Vorzeichen (Anleitung zur Umsatzsteuer-Voranmeldung 2026, Zeile 44), die Erklärung in
  // zwei Feldern ohne Vorzeichen; im Text steht sie deshalb in Worten
  it("nennt Kz 64 in Worten statt mit Vorzeichen", () => {
    expect(kz64InWorten(-22_250_00)).toBe("22.250,00\u00a0€ zurückzuzahlen");
    expect(kz64InWorten(1_200_00)).toBe("1.200,00\u00a0€ nachträglich abziehbar");
  });
});
