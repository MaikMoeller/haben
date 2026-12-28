import { purposeContainsNumber, transactionHasReference } from "@haben/core";
import { and, inArray, or, type SQL, sql } from "drizzle-orm";
import { bankAccountIncludedSql, bankOpenAmountSql } from "../../db/bank-open.ts";
import { db, schema } from "../../db/index.ts";
import { nichtPrivat } from "./privat-kennzeichnung.ts";

/*
 * Vor einer Mahnung über die REST-API (#3562): Liegt im Bankabgleich noch ein Eingang, der die Rechnung bezahlen könnte?
 * Gezählt wird jeder offene Teil eines Zugangs auf einem Konto im Abgleich, nicht als privat gekennzeichnet, der genau den
 * offenen Betrag oder bei einer Ratenzahlung (#4065) den einer Rate hat, die Rechnungsnummer nennt oder den Verwendungszweck der Rechnung (BT-83, nur bei übernommenen
 * Rechnungen gesetzt), wie sie der Abgleich erkennt (purposeContainsNumber, transactionHasReference). Ohne Grenze beim
 * Datum: Ein Dienst, der im Voraus einzieht, bekommt die Zahlung auch vor der Rechnung. Ein Treffer zu viel kostet nur
 * eine Mahnung, die später geht; einer zu wenig eine Mahnung an jemanden, der schon gezahlt hat.
 */

/** Wie compact in packages/core/src/matching-text.ts: nur Buchstaben und Ziffern, klein */
const kompakt = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Vorauswahl in der Datenbank: die Spalte enthält den Text ohne Trennzeichen; ob er für sich steht, prüft danach der Abgleich */
const enthaelt = (spalte: SQL, text: string): SQL => sql`regexp_replace(lower(coalesce(${spalte}, '')), '[^a-z0-9]', '', 'g') like ${`%${text}%`}`;

export async function eingangZurRechnungOffen(rechnung: {
  number: string;
  paymentReference: string;
  open: number;
  raten?: readonly number[];
}): Promise<boolean> {
  const t = schema.bankTransactions;
  const betraege = [rechnung.open, ...(rechnung.raten ?? [])];
  const nummer = kompakt(rechnung.number);
  const zweck = kompakt(rechnung.paymentReference);
  const rows = await db
    .select({ purpose: t.purpose, bankReference: t.bankReference, endToEndId: t.endToEndId, open: bankOpenAmountSql.mapWith(Number) })
    .from(t)
    .where(
      and(
        sql`${bankOpenAmountSql} > 0`,
        nichtPrivat(),
        bankAccountIncludedSql("bank_transactions.bank_account_id"),
        or(
          inArray(bankOpenAmountSql, betraege),
          nummer.length >= 3 ? enthaelt(sql`${t.purpose}`, nummer) : undefined,
          // Ab dieser Länge zählt transactionHasReference einen Zweck
          zweck.length >= 8 ? or(...[t.purpose, t.bankReference, t.endToEndId].map((spalte) => enthaelt(sql`${spalte}`, zweck))) : undefined,
        ),
      ),
    );
  return rows.some(
    (row) =>
      betraege.includes(row.open) ||
      purposeContainsNumber(row.purpose, rechnung.number) ||
      (zweck.length > 0 && transactionHasReference(row, rechnung.paymentReference)),
  );
}
