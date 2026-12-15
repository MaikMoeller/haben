import { describe, expect, it } from "vitest";
import { einzelunternehmerVortrag, INHABERKAPITAL } from "./inhaberkapital.ts";

describe("Vortrag beim bilanzierenden Einzelunternehmen (#418)", () => {
  it.each([
    ["SKR03", "0881", "1800", "1890", "1200", "8400", "4900"],
    ["SKR04", "2011", "2100", "2180", "1800", "4400", "6300"],
  ] as const)("%s: Ergebnis und Privatbewegungen laufen ins Inhaberkapital", (kr, kapital, entnahme, einlage, bank, erloes, aufwand) => {
    expect(INHABERKAPITAL[kr]).toBe(kapital);
    const vortrag = einzelunternehmerVortrag(kr, [
      { account: kapital, saldo: -100_000 },
      { account: entnahme, saldo: 30_000 },
      { account: einlage, saldo: -10_000 },
      { account: bank, saldo: 130_000 },
      { account: erloes, saldo: -70_000 },
      { account: aufwand, saldo: 20_000 },
    ]);
    expect(Object.fromEntries(vortrag)).toEqual({ [bank]: 130_000, [kapital]: -130_000 });
    expect([...vortrag.values()].reduce((s, v) => s + v, 0)).toBe(0);
  });

  it.each([
    ["SKR03", "0881", "1200", "4900"],
    ["SKR04", "2011", "1800", "6300"],
  ] as const)("%s: Verlust mindert das Kapital, Nullsalden entfallen", (kr, kapital, bank, aufwand) => {
    expect(
      Object.fromEntries(
        einzelunternehmerVortrag(kr, [
          { account: kapital, saldo: -10_000 },
          { account: bank, saldo: 7_000 },
          { account: aufwand, saldo: 3_000 },
        ]),
      ),
    ).toEqual({ [bank]: 7_000, [kapital]: -7_000 });
    expect(
      einzelunternehmerVortrag(kr, [
        { account: kapital, saldo: -10_000 },
        { account: aufwand, saldo: 10_000 },
      ]).size,
    ).toBe(0);
  });
});
