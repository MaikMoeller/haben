import { describe, expect, it } from "vitest";
import { type Dezimal, vergleich } from "../lohnsteuer/dezimal.ts";
import { PAP_2025 } from "../lohnsteuer/pap-2025.ts";
import { PAP_2026 } from "../lohnsteuer/pap-2026.ts";
import { SV_2025, SV_2026, type SvJahreswerte } from "./werte.ts";

/** Gleich im Zahlenwert: Cent bzw. Basispunkte als Dezimalzahl wie im PAP (930 Basispunkte = 0,093) */
const gleich = (pap: Dezimal, wert: number, stellen: number) => vergleich(pap, { wert: BigInt(wert), stellen }) === 0;

describe.each([
  { sv: SV_2025, pap: PAP_2025, grenze: 556_00 },
  { sv: SV_2026, pap: PAP_2026, grenze: 603_00 },
])("Sozialversicherungswerte $sv.jahr", ({ sv, pap, grenze }) => {
  it("nennt für jeden Wert eine Quelle", () => {
    const felder = Object.keys(sv.werte) as (keyof SvJahreswerte)[];
    expect(Object.keys(sv.quellen).sort()).toEqual([...felder].sort());
    for (const feld of felder) expect(sv.quellen[feld].length, feld).toBeGreaterThan(10);
  });

  it("passt zum Rentenbeitrag im PAP desselben Jahres und zur Minijobgrenze", () => {
    expect(pap.jahr).toBe(sv.jahr);
    expect(gleich(pap.RVSATZAN, sv.werte.rv / 2, 4)).toBe(true);
    expect(sv.werte.geringfuegigkeitsgrenze).toBe(grenze);
  });
});
