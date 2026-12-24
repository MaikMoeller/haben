import { describe, expect, it } from "vitest";
import { auszugName, saldenHinweise, vorgaengerEnde } from "./kontoauszug.ts";

const auszug = (id: string, periodFrom: string, periodTo: string, closingBalance: number, cancelledAt: string | null = null) => ({
  id,
  periodFrom,
  periodTo,
  closingBalance,
  cancelledAt,
});

describe("Anzeige der Kontoauszüge (#2546)", () => {
  const liste = [
    auszug("jan", "2026-01-01", "2026-01-31", 1),
    auszug("feb", "2026-02-01", "2026-02-28", 2),
    auszug("feb-storno", "2026-02-01", "2026-02-28", 3, "2026-03-02"),
  ];

  it("vergleicht nur mit dem unmittelbar davor endenden, nicht stornierten Auszug", () => {
    expect(vorgaengerEnde(liste, { id: null, periodFrom: "2026-03-01" })).toBe(2);
    expect(vorgaengerEnde(liste, { id: "feb", periodFrom: "2026-02-01" })).toBe(1);
    expect(vorgaengerEnde(liste, { id: null, periodFrom: "2026-05-01" })).toBeNull();
  });

  it("nennt Auszug und Abweichungen", () => {
    expect(auszugName({ periodFrom: "2026-03-01", periodTo: "2026-03-31", number: "3/2026" })).toBe("Auszug 3/2026 (01.03.2026 – 31.03.2026)");
    expect(saldenHinweise({ differenzEnde: 4590, differenzAnfang: null })).toEqual(["Anfangssaldo und Umsätze weichen um +45,90\u00a0€ vom Endsaldo ab."]);
    expect(saldenHinweise({ differenzEnde: null, differenzAnfang: null })).toEqual([]);
  });
});
