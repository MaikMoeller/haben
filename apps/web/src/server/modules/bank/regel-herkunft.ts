// Ob eine Kategoriebuchung aus dem Vorschlag einer eigenen Buchungsregel stammt (#4497): Solche Buchungen zählen nicht
// als Lernhistorie, sonst lehrte eine schmale Regel alle Umsätze derselben Gegenpartei.

import { kalenderjahr, sphaerenAktiv } from "@haben/core";
import type { Tx } from "../../db/index.ts";
import { kleinunternehmerForMonth, loadCompany } from "../stammdaten/index.ts";
import { buchungsregelVorschlag, ladeBuchungsregeln } from "./buchungsregeln.ts";
import type { LockedTransaction } from "./payment-booking.ts";

export async function stammtAusBuchungsregel(
  tx: Tx,
  bank: Pick<LockedTransaction, "amount" | "open" | "bookingDate" | "counterpartyName" | "transactionPurpose" | "bankAccountId" | "purpose">,
  amount: number,
  kategorie: { kategorie: string; steuersatz: number; ownAccountId?: string | null },
  regelId?: string | null,
): Promise<boolean> {
  if (amount !== bank.amount || !regelId || bank.purpose === "privat" || bank.open !== bank.amount) return false;
  const regeln = await ladeBuchungsregeln();
  if (regeln.length === 0) return false;
  const company = await loadCompany(tx);
  const kleinunternehmer = await kleinunternehmerForMonth(kalenderjahr(bank.bookingDate), Number(bank.bookingDate.slice(5, 7)), tx);
  const vorschlag = buchungsregelVorschlag(
    {
      bookingDate: bank.bookingDate,
      amount: bank.amount,
      counterpartyName: bank.counterpartyName,
      purpose: bank.transactionPurpose,
    },
    bank.bankAccountId,
    regeln,
    kleinunternehmer,
    sphaerenAktiv(company),
  );
  if (!vorschlag?.regel || vorschlag.regel.id !== regelId) return false;
  const ziel = vorschlag.kategorie;
  return (
    !!ziel &&
    ziel.kategorie === kategorie.kategorie &&
    ziel.steuersatz === kategorie.steuersatz &&
    (ziel.ownAccount?.id ?? null) === (kategorie.ownAccountId ?? null)
  );
}
