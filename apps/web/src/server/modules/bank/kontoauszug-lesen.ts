import { auszugKandidatenZeitraum, type AuszugZeitraum, type Cents, imAuszugZeitraum } from "@haben/core";
import { and, asc, desc, eq, gte, lte, sql } from "drizzle-orm";
import { bankDuplicateConfirmedSql } from "../../db/bank-open.ts";
import { db, schema } from "../../db/index.ts";

/* Lesen zu den Kontoauszügen (#2546): Liste je Konto, Umsätze zur Auswahl, der Auszug eines Umsatzes und die Datei */

const s = schema.bankStatements;
const v = schema.bankStatementTransactions;
const c = schema.bankStatementCancellations;
const t = schema.bankTransactions;

export type Auszug = Awaited<ReturnType<typeof auszugListe>>[number];

/** Alle Auszüge eines Kontos, neueste zuerst, mit den Kennungen ihrer Umsätze und deren Summe */
export async function auszugListe(accountId: string) {
  const rows = await db
    .select({
      id: s.id,
      filename: s.filename,
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      number: s.number,
      openingBalance: s.openingBalance,
      closingBalance: s.closingBalance,
      lockedAt: s.lockedAt,
      cancelledAt: c.createdAt,
      transactionIds: sql<string[]>`coalesce(array_agg(${v.transactionId}) filter (where ${v.transactionId} is not null), '{}')`,
      sum: sql<Cents>`coalesce(sum(${t.amount}), 0)`.mapWith(Number),
    })
    .from(s)
    .leftJoin(c, eq(c.statementId, s.id))
    .leftJoin(v, eq(v.statementId, s.id))
    .leftJoin(t, eq(t.id, v.transactionId))
    .where(eq(s.bankAccountId, accountId))
    .groupBy(s.id, c.createdAt)
    .orderBy(desc(s.periodTo), desc(s.periodFrom), desc(s.createdAt));
  return rows;
}

/**
 * Umsätze, die auf einen Auszug dieses Zeitraums passen können: im Zeitraum samt Spielraum, ohne die auf einem anderen
 * nicht stornierten Auszug. `vorgewaehlt`: im Zeitraum und keine bestätigte Dublette.
 */
export async function auszugKandidaten(accountId: string, zeitraum: AuszugZeitraum, statementId: string | null) {
  const spielraum = auszugKandidatenZeitraum(zeitraum);
  const vergeben = sql`exists (select 1 from ${v} where ${v.transactionId} = ${t}.id and ${v.statementId} <> ${statementId ?? "00000000-0000-0000-0000-000000000000"}
    and not exists (select 1 from ${c} where ${c.statementId} = ${v.statementId}))`;
  const rows = await db
    .select({
      id: t.id,
      bookingDate: t.bookingDate,
      amount: t.amount,
      counterpartyName: t.counterpartyName,
      purpose: t.purpose,
      dublette: bankDuplicateConfirmedSql.mapWith(Boolean),
    })
    .from(t)
    .where(and(eq(t.bankAccountId, accountId), gte(t.bookingDate, spielraum.von), lte(t.bookingDate, spielraum.bis), sql`not ${vergeben}`))
    .orderBy(asc(t.bookingDate), asc(t.createdAt), asc(t.id));
  return rows.map((u) => {
    const imZeitraum = imAuszugZeitraum(u.bookingDate, zeitraum);
    return { ...u, imZeitraum, vorgewaehlt: imZeitraum && !u.dublette };
  });
}

/** Der nicht stornierte Auszug, auf dem ein Umsatz steht; null, wenn keiner */
export async function auszugZumUmsatz(transactionId: string) {
  const [row] = await db
    .select({
      id: s.id,
      bankAccountId: s.bankAccountId,
      number: s.number,
      periodFrom: s.periodFrom,
      periodTo: s.periodTo,
      lockedAt: s.lockedAt,
    })
    .from(v)
    .innerJoin(s, eq(s.id, v.statementId))
    .where(and(eq(v.transactionId, transactionId), sql`not exists (select 1 from ${c} where ${c.statementId} = ${s.id})`));
  return row ?? null;
}

export async function auszugDatei(id: string) {
  const [file] = await db.select({ filename: s.filename, sha256: s.sha256, mimeType: s.mimeType }).from(s).where(eq(s.id, id));
  return file ?? null;
}
