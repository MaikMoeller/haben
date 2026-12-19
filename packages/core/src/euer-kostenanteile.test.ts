import { describe, expect, it } from "vitest";
import { type EuerKostenanteil, euerKostenanteile } from "./euer-kostenanteile.ts";

const teil = (kost1: string | null, kost2: string | null, betrag: number): EuerKostenanteil => ({ kost1, kost2, betrag });
const betraege = (teile: readonly EuerKostenanteil[], ziel: number) => euerKostenanteile(teile, ziel)?.map(({ betrag }) => betrag);

describe("Kostenanteile eines EÜR-Betrags", () => {
  it("verteilt die ganzen Cent kumulativ, ohne positiven Anteilen einen negativen Rest zuzuweisen", () => {
    const teile = ["A", "B", "C", "D", "E"].map((code) => teil(code, null, 1));
    expect(betraege(teile, 3)).toEqual([1, 0, 1, 0, 1]);
    expect(betraege(teile, 5)).toEqual([1, 1, 1, 1, 1]);
    expect(betraege(teile, 0)).toEqual([0, 0, 0, 0, 0]);
  });

  it("beachtet gegenläufige Anteile und rundet Storno und Ursprungsbuchung symmetrisch", () => {
    const teile = [teil("A", null, 3), teil("B", null, -1)];
    expect(betraege(teile, 1)).toEqual([2, -1]);
    expect(betraege(teile, -1)).toEqual([-2, 1]);
    expect(
      betraege(
        teile.map(({ betrag, ...rest }) => ({ ...rest, betrag: -betrag })),
        -1,
      ),
    ).toEqual([-2, 1]);
    expect(betraege(teile, 2)).toEqual([3, -1]);
  });

  it("rundet große Centbeträge vor der Umwandlung in Number", () => {
    const teile = [teil("A", null, 500_000_001), teil("B", null, 499_999_999)];
    expect(betraege(teile, 999_999_999)).toEqual([500_000_000, 499_999_999]);
    expect(betraege(teile, -999_999_999)).toEqual([-500_000_000, -499_999_999]);
  });
  it("gruppiert ein Paar unabhängig von der Eingabereihenfolge und trennt gleiche Kennungen in verschiedenen Dimensionen", () => {
    const a = teil("NORD", null, 1);
    const b = teil(null, "NORD", 1);
    const c = teil("NORD", "NORD", 1);
    const teile = [a, b, teil("NORD", null, 2), c];
    const ergebnis = euerKostenanteile(teile, 5);
    expect(ergebnis).toEqual(expect.arrayContaining([teil("NORD", null, 3), b, c]));
    expect(ergebnis).toHaveLength(3);
    expect(euerKostenanteile([...teile].reverse(), 5)).toEqual(ergebnis);
  });

  it("unterscheidet eine belegte Buchung ohne Kostenstelle von einer fehlenden oder saldierten Grundlage", () => {
    expect(euerKostenanteile([teil(null, null, 10)], 1)).toEqual([teil(null, null, 1)]);
    expect(euerKostenanteile(undefined, 1)).toBeUndefined();
    expect(euerKostenanteile([], 1)).toBeUndefined();
    expect(euerKostenanteile([teil("A", null, 5), teil("B", null, -5)], 1)).toBeUndefined();
  });
});
