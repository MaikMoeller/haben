import { and, asc, desc, eq, inArray, isNull, type SQL, sql } from "drizzle-orm";
import { bankAccountIncludedSql, bankOpenAmountSql, bankPrivateMarkedSql } from "../../db/bank-open.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { externeHerkunft } from "./externe-herkunft.ts";
import { type TransactionFilter, umsatzFilter, zaehleUmsaetze } from "./transaction-list.ts";
import { STANDARD_SORTIERUNG, umsatzReihenfolge } from "./umsatzliste.ts";

/*
 * Umsätze mit ihrem Zuordnungsstand, wie `GET /bankumsaetze` sie liest (#2857): offener Teil, geltende Zuordnungen und
 * Herkunft aus einer externen Quelle. Offen und zugeordnet heißt dasselbe wie im Bankabgleich (transaction-list.ts).
 * Ausgeschlossene Konten (#462) fehlen auch hier, stillgelegte bleiben.
 */

const t = schema.bankTransactions;
const konto = schema.bankAccounts;
const a = schema.allocations;

interface UmsatzStandFilter {
  accountId?: string | undefined;
  status: TransactionFilter;
  from?: string | undefined;
  to?: string | undefined;
}

/**
 * Umsatz, Zuordnungen und Anzahl aus demselben Stand der Datenbank: Eine Zuordnung, die während des Lesens entsteht oder
 * aufgehoben wird, änderte sonst den offenen Teil, ohne in der Liste der Zuordnungen zu stehen.
 */
const lesend = <T>(lesen: (tx: Tx) => Promise<T>): Promise<T> => db.transaction(lesen, { isolationLevel: "repeatable read", accessMode: "read only" });

const nichtAusgeschlossen = bankAccountIncludedSql("bank_transactions.bank_account_id");

const umsaetze = (tx: Tx, bedingungen: SQL[]) =>
  tx
    .select({
      id: t.id,
      accountId: t.bankAccountId,
      accountName: konto.name,
      bookingDate: t.bookingDate,
      amount: t.amount,
      open: bankOpenAmountSql.mapWith(Number),
      counterpartyName: t.counterpartyName,
      purpose: t.purpose,
      privateMarked: bankPrivateMarkedSql.mapWith(Boolean),
    })
    .from(t)
    .innerJoin(konto, eq(konto.id, t.bankAccountId))
    .where(and(...bedingungen));

/** Geltende Zuordnungen in der Reihenfolge des Bankabgleichs; eine aufgehobene fehlt samt ihrer Gegenzeile */
const zuordnungen = (tx: Tx, umsatzIds: string[]) =>
  tx
    .select({
      transactionId: a.transactionId,
      kind: a.kind,
      amount: a.amount,
      invoiceId: a.invoiceId,
      documentId: a.documentId,
      vatReturnId: a.vatReturnId,
      category: a.category,
    })
    .from(a)
    .where(and(inArray(a.transactionId, umsatzIds), isNull(a.reversesId), sql`not exists (select 1 from allocations r where r.reverses_id = ${a.id})`))
    .orderBy(asc(a.createdAt), desc(a.amount), asc(a.id));

async function mitStand(tx: Tx, rows: Awaited<ReturnType<typeof umsaetze>>) {
  const ids = rows.map((row) => row.id);
  const herkunft = await externeHerkunft(ids, tx);
  const zugeordnet = await zuordnungen(tx, ids);
  return rows.map((row) => ({ ...row, zuordnungen: zugeordnet.filter((z) => z.transactionId === row.id), herkunft: herkunft.get(row.id) ?? null }));
}

export type UmsatzMitStand = Awaited<ReturnType<typeof mitStand>>[number];

/** Eine Seite Umsätze, der neueste zuerst, und die Anzahl aller Treffer */
export async function umsaetzeMitStand({ accountId, status, from, to }: UmsatzStandFilter, { limit, offset }: { limit: number; offset: number }) {
  const bedingungen = [nichtAusgeschlossen, ...umsatzFilter(status, { text: "", von: from, bis: to }), ...(accountId ? [eq(t.bankAccountId, accountId)] : [])];
  return lesend(async (tx) => {
    // Zuletzt die ID: Beim seitenweisen Lesen braucht auch ein Gleichstand eine eindeutige Reihenfolge
    const seite = await umsaetze(tx, bedingungen)
      .orderBy(...umsatzReihenfolge(STANDARD_SORTIERUNG), asc(t.id))
      .limit(limit)
      .offset(offset);
    return { rows: await mitStand(tx, seite), total: await zaehleUmsaetze(bedingungen, tx) };
  });
}

/** Ein Umsatz mit seinem Stand; null, wenn es ihn nicht gibt oder sein Konto ausgeschlossen ist */
export async function umsatzMitStand(id: string): Promise<UmsatzMitStand | null> {
  return lesend(async (tx) => (await mitStand(tx, await umsaetze(tx, [nichtAusgeschlossen, eq(t.id, id)])))[0] ?? null);
}
