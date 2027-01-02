import type { Discount } from "@haben/core";
import { describe, expect, it } from "vitest";
import { discountsForPart } from "./confirmation-discount.ts";

const betrag = (value: number): Discount => ({ kind: "betrag", value });
const line = (position: number, quantity: number, unitPrice: number, discount: Discount | null = null) => ({
  position,
  quantity,
  unitPrice,
  taxRate: 1900,
  discount,
});

/** Rechnungen nacheinander, jede über die genannten Mengen */
function nacheinander(order: ReturnType<typeof line>[], gesamt: Discount | null, rechnungen: Record<number, number>[]) {
  const billed = new Map<number, number>();
  return rechnungen.map((mengen) => {
    const chosen = new Map(Object.entries(mengen).map(([position, quantity]) => [Number(position), quantity]));
    const result = discountsForPart(order, gesamt, (position) => billed.get(position) ?? 0, chosen);
    for (const [position, quantity] of chosen) billed.set(position, (billed.get(position) ?? 0) + quantity);
    return { position: result.lines.get(1)?.value ?? 0, gesamt: result.document?.value ?? 0 };
  });
}

describe("Feste Rabatte auf Teilrechnungen (#4707)", () => {
  it("teilt den Positionsrabatt nach der Menge, zusammen genau der vereinbarte Betrag", () => {
    const order = [line(1, 3_000, 10_000, betrag(1_000))];
    expect(nacheinander(order, null, [{ 1: 1_000 }, { 1: 1_000 }, { 1: 1_000 }]).map((r) => r.position)).toEqual([333, 334, 333]);
    expect(nacheinander(order, null, [{ 1: 3_000 }])[0]!.position).toBe(1_000);
  });

  it("teilt den Gesamtrabatt nach dem Betrag der Positionen", () => {
    const order = [line(1, 10_000, 10_000), line(2, 1_000, 100_000)];
    expect(nacheinander(order, betrag(10_001), [{ 1: 6_000 }, { 2: 1_000 }, { 1: 4_000 }]).map((r) => r.gesamt)).toEqual([3_000, 5_001, 2_000]);
  });

  it("erhöht den Rabatt nicht, wenn mehr als bestätigt berechnet wird", () => {
    const order = [line(1, 10_000, 10_000, betrag(1_000))];
    expect(nacheinander(order, betrag(900), [{ 1: 12_000 }, { 1: 1_000 }])).toEqual([
      { position: 1_000, gesamt: 900 },
      { position: 0, gesamt: 0 },
    ]);
  });

  it("lässt Prozente stehen und behält das Vorzeichen einer Gutschriftposition", () => {
    const prozent: Discount = { kind: "prozent", value: 500 };
    const result = discountsForPart([line(1, 2_000, 10_000, prozent), line(2, 2_000, -5_000, betrag(-100))], prozent, () => 0, new Map([[2, 1_000]]));
    expect(result.document).toEqual(prozent);
    expect(result.lines.get(1)).toEqual(prozent);
    expect(result.lines.get(2)).toEqual(betrag(-50));
  });
});
