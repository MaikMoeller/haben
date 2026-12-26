// Geldkonto je Konto aus „Bank“ (Bank-Sachkonto #1853, Kreditkarte #2615): wählen beim Anlegen, ändern nur vor der ersten Buchung

import { ACCOUNTS, BANK_SACHKONTO_MAX, bankSachkonto, type Geldkontowahl, type Kontenrahmen } from "@haben/core";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { BankError } from "./bank-error.ts";

/**
 * Abstand des Bank-Sachkontos zur Bank, 1 bis 88 (SKR03 1201–1288, SKR04 1801–1888); null bucht ein Bankkonto auf die Bank
 * 1200 bzw. 1800 und einen Zahlungsdienstleister auf sein Verrechnungskonto (1361 … bzw. 1461 …)
 */
export const bankLedgerIndexSchema = z.number().int().min(1).max(BANK_SACHKONTO_MAX).nullable();

type Konto = Geldkontowahl & { id: string; name: string; purpose: string; provider: string | null; iban: string | null };

/**
 * Ob das Geldkonto fest ist: Ein Umsatz ist zugeordnet (also gebucht) oder es gibt einen Anfangsbestand. Dieselbe Prüfung
 * macht der Trigger bank_accounts_geldkonto_fest ein zweites Mal.
 */
export async function geldkontoFest(tx: Pick<Tx, "execute">, accountId: string): Promise<boolean> {
  const rows = await tx.execute<{ fest: boolean }>(sql`
    select exists (select 1 from allocations a join bank_transactions t on t.id = a.transaction_id where t.bank_account_id = ${accountId})
        or exists (select 1 from bank_opening_balances where bank_account_id = ${accountId}) as fest`);
  return rows[0]?.fest === true;
}

/** Kein anderes Konto bucht schon auf dieses Bank-Sachkonto; sperrt die Tabelle gegen eine gleichzeitige Vergabe */
async function sachkontoFrei(tx: Tx, bankLedgerIndex: number, kontenrahmen: Kontenrahmen, ausser?: string) {
  // Ohne Sperre sähen zwei gleichzeitige Anlagen das Konto frei, und die zweite scheiterte an der Eindeutigkeit ohne Meldung
  await tx.execute(sql`lock table bank_accounts in share row exclusive mode`);
  const [belegt] = await tx
    .select({ name: schema.bankAccounts.name })
    .from(schema.bankAccounts)
    .where(and(eq(schema.bankAccounts.bankLedgerIndex, bankLedgerIndex), ausser ? ne(schema.bankAccounts.id, ausser) : undefined))
    .limit(1);
  if (belegt) throw new BankError(`Auf das Sachkonto ${bankSachkonto(kontenrahmen, bankLedgerIndex)} bucht schon das Konto „${belegt.name}“.`);
}

/** Erstes freies Verrechnungskonto eines Zahlungsdienstleisters oder einer Kreditkarte; sperrt die Tabelle gegen eine gleichzeitige Vergabe */
export async function freierLedgerIndex(tx: Tx): Promise<number> {
  // Sperre gegen zwei gleichzeitige Anlagen mit derselben Nummer; die Spalte ist zusätzlich eindeutig
  await tx.execute(sql`lock table bank_accounts in share row exclusive mode`);
  const used = new Set(
    (await tx.select({ i: schema.bankAccounts.ledgerIndex }).from(schema.bankAccounts).where(isNotNull(schema.bankAccounts.ledgerIndex))).map((r) => r.i),
  );
  const ledgerIndex = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((i) => !used.has(i));
  if (!ledgerIndex) throw new BankError("Es gibt schon neun Zahlungsdienstleister oder Kreditkarten mit Verrechnungskonto; mehr sieht Haben nicht vor.");
  return ledgerIndex;
}

/** Kein anderes Konto bucht schon auf die Kreditkartenabrechnung; sperrt wie sachkontoFrei */
async function kartenabrechnungFrei(tx: Tx, kontenrahmen: Kontenrahmen, ausser?: string) {
  await tx.execute(sql`lock table bank_accounts in share row exclusive mode`);
  const [belegt] = await tx
    .select({ name: schema.bankAccounts.name })
    .from(schema.bankAccounts)
    .where(and(eq(schema.bankAccounts.cardClearingAccount, true), ausser ? ne(schema.bankAccounts.id, ausser) : undefined))
    .limit(1);
  if (belegt) throw new BankError(`Auf die Kreditkartenabrechnung ${ACCOUNTS[kontenrahmen].kreditkartenabrechnung} bucht schon das Konto „${belegt.name}“.`);
}

/** Geldkonto eines neuen Kontos mit IBAN bzw. einer Kreditkarte; kein Bank-Sachkonto für Karte oder privates Konto, keins doppelt */
export async function neuesGeldkonto(
  tx: Tx,
  wahl: { purpose: string; bankLedgerIndex: number | null; cardClearingAccount: boolean },
  kontenrahmen: Kontenrahmen,
): Promise<Geldkontowahl> {
  if (wahl.purpose === "kreditkarte") {
    if (wahl.bankLedgerIndex !== null) throw new BankError("Eine Kreditkarte bucht nicht auf ein Bank-Sachkonto.");
    if (wahl.cardClearingAccount) await kartenabrechnungFrei(tx, kontenrahmen);
    return { ledgerIndex: wahl.cardClearingAccount ? null : await freierLedgerIndex(tx), bankLedgerIndex: null, cardClearingAccount: wahl.cardClearingAccount };
  }
  if (wahl.cardClearingAccount) throw new BankError("Auf die Kreditkartenabrechnung bucht nur ein Konto mit dem Zweck „Kreditkarte“.");
  await neuesSachkontoPruefen(tx, wahl.purpose, wahl.bankLedgerIndex, kontenrahmen);
  return { ledgerIndex: null, bankLedgerIndex: wahl.bankLedgerIndex, cardClearingAccount: false };
}

/** Prüft die Wahl eines Bank-Sachkontos beim Anlegen: keins für ein privates Konto, keins doppelt */
export async function neuesSachkontoPruefen(tx: Tx, purpose: string, bankLedgerIndex: number | null, kontenrahmen: Kontenrahmen) {
  if (bankLedgerIndex === null) return;
  if (purpose === "privat") throw new BankError("Ein privates Konto bucht auf die Privatkonten, nicht auf ein eigenes Sachkonto.");
  await sachkontoFrei(tx, bankLedgerIndex, kontenrahmen);
}

/** Fehler, wenn sich das Geldkonto eines gebuchten Kontos ändern soll */
function festFehler(konto: Konto, purpose: string, kontenrahmen: Kontenrahmen): BankError {
  // Ein privates Konto hat kein Sachkonto; die gebuchten Zeilen blieben sonst auf einem Konto ohne Bankkonto stehen
  if (purpose === "privat" && konto.bankLedgerIndex !== null)
    return new BankError(
      `Ein Konto mit eigenem Sachkonto wird nach der ersten Buchung nicht mehr privat: Seine Buchungen stehen auf ${bankSachkonto(kontenrahmen, konto.bankLedgerIndex)}.`,
    );
  if (konto.provider)
    return konto.purpose === purpose
      ? new BankError("Das Sachkonto lässt sich nur ändern, solange kein Umsatz des Kontos zugeordnet ist und es keinen Anfangsbestand hat.")
      : new BankError(
          "Der Zweck ändert sich nur, solange noch kein Umsatz des Kontos zugeordnet war und es keinen Anfangsbestand hat. Leg sonst ein neues Konto beim selben Anbieter an und schließ dieses aus.",
        );
  if (purpose === "kreditkarte" || konto.purpose === "kreditkarte")
    return new BankError(
      "Ob das Konto eine Kreditkarte ist und worauf sie bucht, ändert sich nur, solange kein Umsatz zugeordnet ist und es keinen Anfangsbestand hat.",
    );
  return new BankError("Das Sachkonto lässt sich nur ändern, solange kein Umsatz des Kontos zugeordnet ist und es keinen Anfangsbestand hat.");
}

/** Gewünschtes Geldkonto nach „Name und Zweck“, noch ohne Nummer eines neuen Verrechnungskontos */
function gewuenschtesGeldkonto(konto: Konto, purpose: string, gewaehlt: GeldkontoEingabe): Geldkontowahl {
  if (purpose === "kreditkarte") {
    const cardClearingAccount = gewaehlt.cardClearingAccount ?? konto.cardClearingAccount;
    const bisher = konto.purpose === "kreditkarte" ? konto.ledgerIndex : null;
    return { ledgerIndex: cardClearingAccount ? null : bisher, bankLedgerIndex: null, cardClearingAccount };
  }
  const bankLedgerIndex = purpose === "privat" ? null : gewaehlt.bankLedgerIndex === undefined ? konto.bankLedgerIndex : gewaehlt.bankLedgerIndex;
  // Eine Karte, die Bankkonto wird, und ein Dienstleisterkonto, das privat wird (#2864), geben ihr Verrechnungskonto ab; ein
  // Zahlungsdienstleister behält es, solange nichts anderes gewählt ist
  const ledgerIndex = purpose === "zahlungsdienstleister" && bankLedgerIndex === null ? konto.ledgerIndex : null;
  return { ledgerIndex, bankLedgerIndex, cardClearingAccount: false };
}

/** Wahl im Dialog „Name und Zweck“; undefined lässt das Geldkonto, wie es ist */
export type GeldkontoEingabe = { bankLedgerIndex?: number | null; cardClearingAccount?: boolean };

/**
 * Geldkonto eines bestehenden Kontos nach „Name und Zweck“. Ein privates Konto hat nie ein Bank-Sachkonto. Ändert sich etwas,
 * muss das Konto noch frei sein (geldkontoFest). Ein Zahlungsdienstleister bekommt mit null wieder ein Verrechnungskonto und
 * gibt es mit einem Bank-Sachkonto frei, eine Kreditkarte ohne Kreditkartenabrechnung bekommt ein Verrechnungskonto.
 */
export async function geldkontoAendern(tx: Tx, konto: Konto, purpose: string, gewaehlt: GeldkontoEingabe, kontenrahmen: Kontenrahmen): Promise<Geldkontowahl> {
  if (purpose !== "kreditkarte" && konto.purpose === "kreditkarte" && !konto.iban)
    throw new BankError("Ohne IBAN bleibt das Konto eine Kreditkarte; ein Bankkonto braucht eine IBAN.");
  const ziel = gewuenschtesGeldkonto(konto, purpose, gewaehlt);
  const bisher = { ledgerIndex: konto.ledgerIndex, bankLedgerIndex: konto.bankLedgerIndex, cardClearingAccount: konto.cardClearingAccount };
  // Ein Konto mit Verrechnungskonto: Zahlungsdienstleister ohne Bank-Sachkonto, Kreditkarte ohne Kreditkartenabrechnung
  const brauchtNummer =
    ziel.ledgerIndex === null &&
    ((purpose === "zahlungsdienstleister" && ziel.bankLedgerIndex === null) || (purpose === "kreditkarte" && !ziel.cardClearingAccount));
  const gleich =
    !brauchtNummer &&
    ziel.bankLedgerIndex === bisher.bankLedgerIndex &&
    ziel.cardClearingAccount === bisher.cardClearingAccount &&
    ziel.ledgerIndex === bisher.ledgerIndex;
  if (gleich) return bisher;
  if (await geldkontoFest(tx, konto.id)) throw festFehler(konto, purpose, kontenrahmen);
  if (ziel.bankLedgerIndex !== null && ziel.bankLedgerIndex !== bisher.bankLedgerIndex) await sachkontoFrei(tx, ziel.bankLedgerIndex, kontenrahmen, konto.id);
  if (ziel.cardClearingAccount && !bisher.cardClearingAccount) await kartenabrechnungFrei(tx, kontenrahmen, konto.id);
  return brauchtNummer ? { ...ziel, ledgerIndex: await freierLedgerIndex(tx) } : ziel;
}

/**
 * Für die Auswahl „Sachkonto“ (#1853, #2615): Kontenrahmen für die Nummern, die vergebenen Bank-Sachkonten je Abstand mit dem
 * Konto, das darauf bucht, und die Kreditkarte auf der Kreditkartenabrechnung, auch ausgeschlossene Konten (beides ist über
 * alle eindeutig)
 */
export async function sachkontoAuswahl(q: Db | Tx = db) {
  const { kontenrahmen } = await loadCompany(q);
  const rows = await q
    .select({ id: schema.bankAccounts.id, index: schema.bankAccounts.bankLedgerIndex })
    .from(schema.bankAccounts)
    .where(isNotNull(schema.bankAccounts.bankLedgerIndex));
  const [karte] = await q.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.cardClearingAccount, true)).limit(1);
  return {
    kontenrahmen,
    vergebeneSachkonten: Object.fromEntries(rows.map((r) => [r.index!, r.id] as const)) as Record<number, string>,
    kreditkartenabrechnungVon: karte?.id ?? null,
  };
}
