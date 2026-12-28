import { ERTRAG_ELTERN, istErtragEltern, type ErtragEltern } from "./ertragskonten.ts";
import { EXPENSE_CATEGORIES, type ExpenseCategory, type Kontenrahmen } from "./kontenplan.ts";
import { istZinsPrivatEltern, ZINS_PRIVAT_ELTERN, type ZinsPrivatEltern } from "./zins-privatkonten.ts";

/* Vom eigenen Konto zum Konto seiner Elternkategorie; ohne die Prüfregeln aus own-accounts.ts, damit auch manual.ts es lesen kann */

/** Wovon ein eigenes Konto erbt: Ausgabekategorie oder eingebautes Ertrags-, Zins- oder Privatkonto */
export type OwnAccountParent = ExpenseCategory | ErtragEltern | ZinsPrivatEltern;

export const istAusgabe = (parent: OwnAccountParent): parent is ExpenseCategory => Object.hasOwn(EXPENSE_CATEGORIES, parent);

/** Bezeichnung und Konten der Elternkategorie; undefined, wenn es sie nicht mehr gibt */
export function ownAccountParentInfo(parent: string): { label: string; SKR03: string; SKR04: string } | undefined {
  if (istErtragEltern(parent)) return ERTRAG_ELTERN[parent];
  if (istZinsPrivatEltern(parent)) return ZINS_PRIVAT_ELTERN[parent];
  return istAusgabe(parent as OwnAccountParent) ? EXPENSE_CATEGORIES[parent as ExpenseCategory] : undefined;
}

/**
 * Das Konto, mit dem Steuer, EÜR und E-Bilanz rechnen: bei einem eigenen Konto das seiner Elternkategorie, sonst unverändert.
 * Eine Elternkategorie, die es nicht mehr gibt, lässt das Konto, wie es ist, statt jede Auswertung abbrechen zu lassen.
 */
export function resolveOwnAccount(kontenrahmen: Kontenrahmen, account: string, eigene: ReadonlyMap<string, OwnAccountParent>): string {
  return elternkonto(kontenrahmen, account, eigene.get(account));
}

/** Wie `resolveOwnAccount`, wenn die Elternkategorie schon aus own_accounts dazu gelesen ist; ohne sie das Konto selbst */
export const elternkonto = (kontenrahmen: Kontenrahmen, account: string, parent: string | null | undefined): string =>
  (parent && ownAccountParentInfo(parent)?.[kontenrahmen]) || account;
