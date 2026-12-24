import { ACCOUNTS, type Kontenrahmen } from "./kontenplan.ts";
import { paymentProviderAccount } from "./posting.ts";

/*
 * Eigenes Sachkonto je Bankkonto (#1853): neben der Bank 1200 (SKR03) bzw. 1800 (SKR04) die Konten 1201–1288 bzw.
 * 1801–1888. Gespeichert wird der Abstand zur Bank (1 bis 88), nicht die Nummer: Ein Einzelunternehmen kann den
 * Kontenrahmen wechseln, und derselbe Abstand ergibt dann das passende Konto des anderen Rahmens, wie bei den
 * Verrechnungskonten der Zahlungsdienstleister. DATEV-Kontenrahmen SKR03/SKR04 2026 (Art.-Nr. 11174/11175, S. 6): Bank 1200 bzw. 1800,
 * Bank 1 bis Bank 5 auf 1210–1250 bzw. 1810–1850, die übrigen unbeschriftet im selben Bilanzposten; 1289 bzw. 1889 ist mit „R“ gekennzeichnet und erst
 * bebuchbar, wenn ihm eine andere Funktion zugeteilt ist (Legende S. 36); danach Finanzmittelanlagen.
 */

/** Größter Abstand zur Bank: SKR03 1288, SKR04 1888 (1289 bzw. 1889 reserviert) */
export const BANK_SACHKONTO_MAX = 88;

/** Sachkonto eines Bankkontos: ohne Abstand die Bank (1200/1800), sonst 1200+n bzw. 1800+n */
export function bankSachkonto(kontenrahmen: Kontenrahmen, index: number | null): string {
  const bank = ACCOUNTS[kontenrahmen].bank;
  if (index === null) return bank;
  if (!Number.isInteger(index) || index < 1 || index > BANK_SACHKONTO_MAX) throw new RangeError(`Sachkonto ${index} für ein Bankkonto gibt es nicht`);
  return String(Number(bank) + index);
}

/** Abstand eines Kontos zur Bank, wenn es ein Bank-Sachkonto ist (0 = die Bank selbst), sonst null */
export function bankSachkontoIndex(kontenrahmen: Kontenrahmen, account: string): number | null {
  if (!/^\d{4}$/.test(account)) return null;
  const index = Number(account) - Number(ACCOUNTS[kontenrahmen].bank);
  return index >= 0 && index <= BANK_SACHKONTO_MAX ? index : null;
}

/** Bank oder eines der weiteren Bank-Sachkonten */
export function istBankSachkonto(kontenrahmen: Kontenrahmen, account: string): boolean {
  return bankSachkontoIndex(kontenrahmen, account) !== null;
}

/** Alle Bank-Sachkonten eines Rahmens, die Bank zuerst */
export function bankSachkonten(kontenrahmen: Kontenrahmen): string[] {
  return [null, ...Array.from({ length: BANK_SACHKONTO_MAX }, (_, i) => i + 1)].map((i) => bankSachkonto(kontenrahmen, i));
}

/** Die Spalten eines Kontos aus „Bank“, aus denen sein Geldkonto folgt */
export type Geldkontowahl = { ledgerIndex: number | null; bankLedgerIndex: number | null; cardClearingAccount: boolean };

/**
 * Das Geldkonto, auf das ein Konto aus „Bank“ bucht: die Kreditkartenabrechnung einer Kreditkarte (cardClearingAccount,
 * #2615), das Verrechnungskonto eines Zahlungsdienstleisters oder einer Kreditkarte (ledgerIndex), sonst sein Bank-Sachkonto
 * (bankLedgerIndex, ohne die Bank). Höchstens eins davon ist gesetzt (CHECK in der Datenbank).
 */
export function geldkonto(kontenrahmen: Kontenrahmen, konto: Geldkontowahl): string {
  if (konto.cardClearingAccount) return ACCOUNTS[kontenrahmen].kreditkartenabrechnung;
  if (konto.ledgerIndex !== null) return paymentProviderAccount(kontenrahmen, konto.ledgerIndex);
  return bankSachkonto(kontenrahmen, konto.bankLedgerIndex);
}

/**
 * Name je Geldkonto aus „Bank“ (#3761): eigenes Bank-Sachkonto, Verrechnungskonto oder Kreditkartenabrechnung, jedes gehört
 * höchstens einem Konto (Unique-Index in der Datenbank). Auf der Bank 1200 bzw. 1800 buchen alle Konten ohne eigenes
 * Geldkonto, auch private; sie bleibt ohne Namen.
 */
export function geldkontoNamen(kontenrahmen: Kontenrahmen, konten: readonly (Geldkontowahl & { name: string })[]): Map<string, string> {
  const bank = ACCOUNTS[kontenrahmen].bank;
  return new Map(
    konten.flatMap((konto) => {
      const account = geldkonto(kontenrahmen, konto);
      return account === bank ? [] : [[account, konto.name] as const];
    }),
  );
}

/** Kontobezeichnung zur Anzeige, etwa „Bank (Rücklage)“; ohne Namen die Bezeichnung allein */
export function mitGeldkontoName(bezeichnung: string, name: string | undefined): string {
  return name === undefined ? bezeichnung : `${bezeichnung} (${name})`;
}
