import { describe, expect, it } from "vitest";
import { einzelKapitalZuordnung } from "./ebilanz-privatkapital.ts";

describe("Kapitalzuordnung des Einzelunternehmens (#418)", () => {
  it.each([
    ["SKR03", "0881", "0871", "1200"],
    ["SKR04", "2011", "2001", "1800"],
  ] as const)("%s: trennt Anfangskapital von Einlagen und Entnahmen", (kr, variabel, fest, bank) => {
    const anfang = "bs.eqLiab.equity.subscribed.privateAccountSP.beginYear";
    const deposits = "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseDeposits";
    const withdrawals = "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseWithdrawals";
    const sonst = { account: bank, position: "bs.ass.currAss.cashEquiv.bank", saldo: 45_000 };
    const result = einzelKapitalZuordnung(
      kr,
      [
        { account: variabel, vortrag: -20_000, sollJahr: 5_000, habenJahr: 10_000 },
        { account: fest, vortrag: -30_000, sollJahr: 0, habenJahr: 0 },
      ],
      [{ account: variabel, position: anfang, saldo: -25_000 }, { account: fest, position: anfang, saldo: -30_000 }, sonst],
    );
    expect(result).toHaveLength(5);
    expect(result).toEqual(
      expect.arrayContaining([
        sonst,
        { account: variabel, position: anfang, saldo: -20_000 },
        { account: variabel, position: deposits, saldo: -10_000 },
        { account: variabel, position: withdrawals, saldo: 5_000 },
        { account: fest, position: anfang, saldo: -30_000 },
      ]),
    );
  });
  it("erzeugt bei leerem Kapital keine künstlichen Nullpositionen", () => {
    expect(einzelKapitalZuordnung("SKR03", [{ account: "0881", vortrag: 0, sollJahr: 0, habenJahr: 0 }], [])).toEqual([]);
  });
});
