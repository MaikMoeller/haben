import { describe, expect, it } from "vitest";
import { type Dezimal, vergleich } from "../lohnsteuer/dezimal.ts";
import { PAP_2026 } from "../lohnsteuer/pap-2026.ts";
import { SV_2026, type SvJahreswerte } from "./werte.ts";

/** Gleich im Zahlenwert: Cent bzw. Basispunkte als Dezimalzahl wie im PAP (930 Basispunkte = 0,093) */
const gleich = (pap: Dezimal, wert: number, stellen: number) => vergleich(pap, { wert: BigInt(wert), stellen }) === 0;

describe("Sozialversicherungswerte 2026", () => {
  it("nennt für jeden Wert eine Quelle", () => {
    const felder = Object.keys(SV_2026.werte) as (keyof SvJahreswerte)[];
    expect(Object.keys(SV_2026.quellen).sort()).toEqual([...felder].sort());
    for (const feld of felder) expect(SV_2026.quellen[feld].length, feld).toBeGreaterThan(10);
  });

  it("passt zum Rentenbeitrag im PAP 2026 und zur Minijobgrenze", () => {
    expect(gleich(PAP_2026.RVSATZAN, SV_2026.werte.rv / 2, 4)).toBe(true);
    expect(SV_2026.werte.geringfuegigkeitsgrenze).toBe(603_00);
  });
});
