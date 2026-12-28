import { describe, expect, it } from "vitest";
import { type Allocation, zuordnungText } from "./-bank-daten.ts";

const zuordnung = (rest: Partial<Allocation>) => ({ kind: "privat", ...rest }) as Allocation;

describe("Text einer Zuordnung (#3593)", () => {
  it.each([
    ["eigenes Privatkonto", { ownAccountNumber: "1801", ownAccountName: "Haushalt" }, "Privat: Haushalt (1801)"],
    ["ohne eigenes Konto", {}, "Privat"],
    ["Gesellschafter der GbR", { gbrPartner: "Erika Beispiel" }, "Privat · Erika Beispiel"],
    // Der Text der Kategorie nennt das eigene Konto schon
    ["Kategorie", { kind: "kategorie", kategorieLabel: "Mobilfunk (4926)", ownAccountNumber: "4926", ownAccountName: "Mobilfunk" }, /: Mobilfunk \(4926\)$/],
  ] as const)("%s", (_, rest, erwartet) => {
    const text = zuordnungText(zuordnung(rest as Partial<Allocation>), false);
    expect(text).toEqual(typeof erwartet === "string" ? erwartet : expect.stringMatching(erwartet));
  });
});
