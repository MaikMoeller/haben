import { describe, expect, it } from "vitest";
import { einzelunternehmenHinzurechnungen } from "./ertragsteuer-konten.ts";

describe.each([
  ["SKR03", "4650", "4654", "4635", "4320", "2281", "2200", "2208"],
  ["SKR04", "6640", "6644", "6620", "7610", "7641", "7600", "7608"],
] as const)("Außerbilanzielle Korrekturen des Einzelunternehmens (%s)", (kr, bewirtung, nichtabz, geschenke, gewst, gewstAlt, kst, soli) => {
  it("trennt Gewerbesteuer und nicht abziehbare Kosten von gesellschaftseigenen Steuern", () => {
    const salden = [
      { account: bewirtung, saldo: 10_001 },
      { account: nichtabz, saldo: 2_000 },
      { account: geschenke, saldo: 7_000 },
      { account: gewst, saldo: 20_000 },
      { account: gewstAlt, saldo: -3_000 },
      { account: kst, saldo: 999_999 },
      { account: soli, saldo: 99_999 },
    ];
    expect(einzelunternehmenHinzurechnungen(kr, salden)).toEqual({ nichtAbziehbar: 12_000, gewerbesteuer: 17_000 });
  });
  it("verrechnet Erstattungen und bildet keine negative pauschale Bewirtungskorrektur", () => {
    expect(
      einzelunternehmenHinzurechnungen(kr, [
        { account: bewirtung, saldo: -10_000 },
        { account: geschenke, saldo: -3_000 },
        { account: gewst, saldo: -5_000 },
      ]),
    ).toEqual({ nichtAbziehbar: -3_000, gewerbesteuer: -5_000 });
  });
});
