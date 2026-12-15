import type { Cents } from "./money.ts";
import type { EbilanzZuordnung } from "./ebilanz.ts";
import { INHABERKAPITAL } from "./inhaberkapital.ts";
import { isPrivateAccount } from "./manual.ts";
import type { Kontenrahmen } from "./posting.ts";

/** Privatkapital statt gezeichnetem Kapital einer Kapitalgesellschaft, gemäß legalFormEU der HGB-Taxonomie. */
export function einzelkapitalPosition(kontenrahmen: Kontenrahmen, account: string): string | null {
  const kapital = "bs.eqLiab.equity.subscribed.privateAccountSP.";
  if (account === INHABERKAPITAL[kontenrahmen] || account === (kontenrahmen === "SKR03" ? "0871" : "2001")) return `${kapital}beginYear`;
  if (!isPrivateAccount(kontenrahmen, account)) return null;
  const einlage = kontenrahmen === "SKR03" ? Number(account) >= 1890 : Number(account) >= 2180;
  return `${kapital}${einlage ? "incomeUseDeposits" : "incomeUseWithdrawals"}`;
}

/** Direkte Kapitalbewegungen des Jahres sind Einlagen/Entnahmen, keine Änderung des Anfangskapitals. */
export function einzelKapitalZuordnung(
  kontenrahmen: Kontenrahmen,
  rows: readonly { account: string; vortrag: Cents; sollJahr: Cents; habenJahr: Cents }[],
  bisher: readonly EbilanzZuordnung[],
): EbilanzZuordnung[] {
  const anfang = "bs.eqLiab.equity.subscribed.privateAccountSP.beginYear";
  const kapital = rows.filter((r) => einzelkapitalPosition(kontenrahmen, r.account) === anfang);
  return [
    ...bisher.filter((r) => r.position !== anfang),
    ...kapital
      .flatMap((r) => [
        { account: r.account, position: anfang, saldo: r.vortrag },
        { account: r.account, position: "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseDeposits", saldo: -r.habenJahr },
        { account: r.account, position: "bs.eqLiab.equity.subscribed.privateAccountSP.incomeUseWithdrawals", saldo: r.sollJahr },
      ])
      .filter((r) => r.saldo !== 0),
  ];
}
