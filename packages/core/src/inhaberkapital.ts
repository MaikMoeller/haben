import type { Cents } from "./money.ts";
import { isPrivateAccount } from "./manual.ts";
import { carriesForward, type KontoSaldo } from "./vortrag.ts";
import type { Kontenrahmen } from "./posting.ts";

/**
 * DATEV 2026: Kapital (variabler Anteil, nur Einzelunternehmen), SKR03 S. 4 / SKR04 S. 6.
 * https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11174%20SKR03%20BilrUg.pdf
 * https://www.datev.de/content/dam/markenassets/themen-und-produktgruppen/zielgruppen/mandant/unternehmer/branche/bau/11175%20SKR04%20BilrUg.pdf
 */
export const INHABERKAPITAL: Record<Kontenrahmen, string> = { SKR03: "0881", SKR04: "2011" };

/** Ergebnis, Entnahmen und Einlagen verändern das Inhaberkapital; es gibt keinen KapG-Gewinnvortrag. */
export function einzelunternehmerVortrag(kontenrahmen: Kontenrahmen, salden: readonly KontoSaldo[]): Map<string, Cents> {
  const vortrag = new Map<string, Cents>();
  const insKapital = (account: string) =>
    !carriesForward(kontenrahmen, account) || isPrivateAccount(kontenrahmen, account) || account === INHABERKAPITAL[kontenrahmen];
  const kapital = salden.filter(({ account }) => insKapital(account)).reduce((summe, { saldo }) => summe + saldo, 0);
  for (const { account, saldo } of salden) if (!insKapital(account)) vortrag.set(account, (vortrag.get(account) ?? 0) + saldo);
  if (kapital !== 0) vortrag.set(INHABERKAPITAL[kontenrahmen], kapital);
  return new Map([...vortrag].filter(([, saldo]) => saldo !== 0));
}
