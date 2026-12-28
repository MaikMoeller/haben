import { describe, expect, it } from "vitest";
import { nachlassDritterPosting } from "./document-write-off.ts";
import { WRITE_OFF_KINDS } from "./posting.ts";

/*
 * Nachlass eines Dritten auf einen Beleg (#1895), etwa ein Gutschein des Marktplatzes: Er mindert die Anschaffungskosten
 * (§ 255 Abs. 1 Satz 3 HGB), nicht die Vorsteuer (UStAE 17.2 Abs. 7). Alle Daten sind erfunden.
 */
describe("nachlassDritterPosting", () => {
  const zeile = (account: string, betrag: number, kost1: string | null = null, kost2: string | null = null) => ({ account, betrag, kost1, kost2 });

  it.each([
    ["SKR03", "1600", "4964"],
    ["SKR04", "3300", "6837"],
  ] as const)("%s: Verbindlichkeiten an das Aufwandskonto des Belegs, ohne Steuerschlüssel", (kr, verbindlichkeiten, aufwand) => {
    expect(nachlassDritterPosting(-25_00, [zeile(aufwand, 268_07)], kr)).toEqual([
      { account: verbindlichkeiten, debit: 25_00, credit: 0, taxCode: null },
      { account: aufwand, debit: 0, credit: 25_00, taxCode: null },
    ]);
  });

  it("teilt nach dem Aufwand der Zeilen und behält deren Kostenstellen", () => {
    expect(nachlassDritterPosting(-10_00, [zeile("4964", 60_00, "A", "X"), zeile("4930", 40_00, "B")], "SKR03").slice(1)).toEqual([
      { account: "4964", debit: 0, credit: 6_00, taxCode: null, kost1: "A", kost2: "X" },
      { account: "4930", debit: 0, credit: 4_00, taxCode: null, kost1: "B" },
    ]);
  });

  it("geht bei ungeraden Anteilen auf den Cent auf und nimmt keiner Zeile mehr, als sie hat", () => {
    const zeilen = [zeile("4964", 1), zeile("4930", 1), zeile("4910", 1)];
    const lines = nachlassDritterPosting(-2, zeilen, "SKR03");
    expect(lines.reduce((summe, l) => summe + l.debit - l.credit, 0)).toBe(0);
    expect(lines.slice(1).every((l) => l.debit === 0 && l.credit === 1)).toBe(true);
    expect(lines).toHaveLength(3);
  });

  it("ohne Aufwand gibt es nichts zu mindern", () => {
    expect(() => nachlassDritterPosting(-25_00, [], "SKR03")).toThrow(RangeError);
  });

  it("heißt überall gleich", () => {
    expect(WRITE_OFF_KINDS.nachlassDritter).toBe("Nachlass eines Dritten");
  });
});
