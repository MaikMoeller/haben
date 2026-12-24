import { geldkontoNamen, mitGeldkontoName, type Kontenrahmen } from "@haben/core";
import { eq } from "drizzle-orm";
import { bankAccountArchivedSql } from "../../db/bank-open.ts";
import { db, schema, type Tx } from "../../db/index.ts";

/*
 * Namen der Konten aus „Bank“ an ihren Geldkonten (#3761), nur zur Anzeige und bei jedem Aufruf neu gelesen: Ein
 * umbenanntes Konto heißt auch an alten Buchungen so. Exporte nehmen weiter accountName.
 */

const a = schema.bankAccounts;
const spalten = { name: a.name, ledgerIndex: a.ledgerIndex, bankLedgerIndex: a.bankLedgerIndex, cardClearingAccount: a.cardClearingAccount };

/** Ein ausgeschlossenes Konto (#462) gehört nicht zur Firma; seinen Namen behält es nur, wenn aufgehobene Buchungen im Journal stehen (#580) */
const benannt = bankAccountArchivedSql("bank_accounts.id");

/** Je Kontenrahmen Nummer → Name */
export async function loadGeldkontoNamen(executor: Tx | typeof db = db): Promise<Record<Kontenrahmen, Map<string, string>>> {
  const konten = await executor.select(spalten).from(a).where(benannt);
  return { SKR03: geldkontoNamen("SKR03", konten), SKR04: geldkontoNamen("SKR04", konten) };
}

/** Kontenrahmen der Firma und die Namen ihrer Geldkonten in einer Abfrage, für die Schnellsuche (#617) */
export async function kontenrahmenMitGeldkontoNamen(): Promise<{ kontenrahmen: Kontenrahmen; namen: Map<string, string> }> {
  const rows = await db
    .select({ kontenrahmen: schema.company.kontenrahmen, konto: spalten })
    .from(schema.company)
    .leftJoin(a, benannt)
    .where(eq(schema.company.id, 1));
  const kontenrahmen = rows[0]?.kontenrahmen ?? "SKR03";
  const konten = rows.flatMap((row) => (row.konto === null ? [] : [row.konto]));
  return { kontenrahmen, namen: geldkontoNamen(kontenrahmen, konten) };
}

/** Zeilen einer Liste mit dem Namen des Kontos aus „Bank“ hinter der Bezeichnung */
export async function mitGeldkontoNamen<T extends { kontenrahmen: Kontenrahmen; account: string; name: string }>(rows: T[]): Promise<T[]> {
  const namen = await loadGeldkontoNamen();
  return rows.map((row) => ({ ...row, name: mitGeldkontoName(row.name, namen[row.kontenrahmen].get(row.account)) }));
}
