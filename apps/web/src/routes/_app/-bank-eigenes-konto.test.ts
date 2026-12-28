import { describe, expect, it } from "vitest";
import { type Direktkonto, direktkontoZumBuchen } from "./-bank-eigenes-konto.tsx";

const konto = (id: string, parentCategory: string) => ({ id, account: "1801", name: id, parentCategory, archived: false });
const accounts = [konto("haushalt", "privatentnahmen"), konto("einlage", "privateinlagen"), konto("tagesgeld", "zinsertraege")];
const wahl = (rest: Partial<Direktkonto>): Direktkonto => ({ accounts, art: "privat", amount: -100, rechtsform: "einzelunternehmen", id: "haushalt", ...rest });

describe("Eigenes Konto einer Direktbuchung (#3593)", () => {
  it.each([
    ["Entnahme bei einem Ausgang", {}, "haushalt"],
    ["nicht bei einem Eingang", { amount: 100 }, undefined],
    ["Einlage bei einem Eingang", { amount: 100, id: "einlage" }, "einlage"],
    ["nach einem Wechsel der Buchungsart nicht mehr", { art: "zinsertrag", amount: 100 }, undefined],
    ["Zinserträge", { art: "zinsertrag", amount: 100, id: "tagesgeld" }, "tagesgeld"],
    ["nicht an Gebühren", { art: "gebuehren" }, undefined],
    ["nicht an einer Rechnung", { art: "invoice:r1" }, undefined],
    ["nicht in der GbR", { rechtsform: "gbr" }, undefined],
    ["nicht ohne Betrag", { amount: null }, undefined],
    ["ohne Wahl", { id: undefined }, undefined],
  ] as const)("%s", (_, rest, erwartet) => {
    expect(direktkontoZumBuchen(wahl(rest))).toBe(erwartet);
  });
});
