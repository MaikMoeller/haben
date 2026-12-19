import { addDays } from "@haben/core";
import type { ParsedTransaction } from "@haben/import";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { bankOpenAmountSql } from "../../db/bank-open.ts";
import { schema, type Tx } from "../../db/index.ts";

/*
 * Übergang für Umsätze aus 0.10.0 bis 0.18.0 (#654): Dort las Haben einen Buchungstag mit Offset (`2026-10-05+02:00`,
 * camt-tage.ts) auf einem Server in UTC als Vortag. Der nächste Abruf überlappt und liefert die letzten Tage noch einmal,
 * jetzt mit dem richtigen Tag und deshalb mit einem anderen Dubletten-Hash. Umsätze sind unveränderlich, der neue kommt
 * also dazu, und der Nutzer entscheidet über das Paar.
 */

interface Vortagspaar {
  /** Dubletten-Hash des neuen Umsatzes; die Kennung bekommt er erst beim Speichern */
  neu: string;
  alt: string;
  altBleibt: boolean;
}

type Vergleich = Pick<ParsedTransaction, "bookingDate" | "amount" | "currency" | "purpose"> & { iban?: string | null; reference?: string | null };

const schluessel = (u: Vergleich) => JSON.stringify([u.bookingDate, u.amount, u.currency, u.iban || null, u.purpose, u.reference || null]);

/**
 * Neue Umsätze eines FinTS-Abrufs, die schon mit dem Vortag aus FinTS gespeichert sind: gleicher Betrag, gleiche Gegen-IBAN,
 * gleicher Verwendungszweck und gleiche Bankreferenz. Was der Abruf am Vortag selbst noch nennt, ist eine eigene Zahlung und
 * bleibt außen vor. Nennt die Bank keine Referenz, sind gleiche Zahlungen an zwei Tagen nacheinander nicht sicher zu trennen.
 *
 * Bleiben soll der richtige Tag, denn er entscheidet über den Zeitraum in Voranmeldung und EÜR. Nur wenn der alte Umsatz
 * schon zugeordnet ist und beide Tage im selben Monat liegen, bleibt der alte, sonst müsste der Nutzer ohne Nutzen umbuchen.
 *
 * Sperrt die alten Umsätze vor dem ersten Eintrag ins Änderungsprotokoll, wie lockImportObservations, und liest sie erst
 * danach: Eine Zuordnung, auf die die Sperre gewartet hat, zählt dann schon mit.
 */
export async function vortagspaare(
  tx: Tx,
  accountId: string,
  rows: ParsedTransaction[],
  fresh: (ParsedTransaction & { dedupHash: string })[],
): Promise<Vortagspaar[]> {
  const vortage = [...new Set(fresh.map((row) => addDays(row.bookingDate, -1)))];
  if (vortage.length === 0) return [];
  const t = schema.bankTransactions;
  const gesperrt = await tx
    .select({ id: t.id })
    .from(t)
    .innerJoin(schema.bankImports, eq(schema.bankImports.id, t.importId))
    .where(and(eq(t.bankAccountId, accountId), eq(schema.bankImports.format, "fints"), inArray(t.bookingDate, vortage)))
    .orderBy(asc(t.id))
    .for("key share", { of: t });
  if (gesperrt.length === 0) return [];
  const gespeichert = await tx
    .select({
      id: t.id,
      bookingDate: t.bookingDate,
      amount: t.amount,
      currency: t.currency,
      purpose: t.purpose,
      iban: t.counterpartyIban,
      reference: t.bankReference,
      offen: sql<boolean>`${bankOpenAmountSql} = ${t.amount}`,
    })
    .from(t)
    .where(
      inArray(
        t.id,
        gesperrt.map(({ id }) => id),
      ),
    )
    .orderBy(asc(t.id));
  const alte = new Map<string, typeof gespeichert>();
  for (const alt of gespeichert) alte.set(schluessel(alt), [...(alte.get(schluessel(alt)) ?? []), alt]);
  const ausAbruf = (row: ParsedTransaction) => ({ ...row, iban: row.counterpartyIban, reference: row.bankReference });
  // Je Umsatz, den der Abruf am alten Tag noch nennt, fällt ein gespeicherter weg
  for (const row of rows) alte.get(schluessel(ausAbruf(row)))?.shift();
  return fresh.flatMap((row) => {
    const alt = alte.get(schluessel({ ...ausAbruf(row), bookingDate: addDays(row.bookingDate, -1) }))?.shift();
    if (!alt) return [];
    return [{ neu: row.dedupHash, alt: alt.id, altBleibt: !alt.offen && alt.bookingDate.slice(0, 7) === row.bookingDate.slice(0, 7) }];
  });
}

/** Legt je Paar einen offenen Dublettenverdacht an, am Umsatz, der weichen soll */
export async function vortagsverdacht(tx: Tx, paare: Vortagspaar[], transactionIds: ReadonlyMap<string, string>) {
  if (paare.length === 0) return;
  await tx
    .insert(schema.bankDuplicateReviews)
    .values(
      paare.map(({ neu, alt, altBleibt }) => {
        const id = transactionIds.get(neu)!;
        return altBleibt ? { transactionId: id, originalTransactionId: alt } : { transactionId: alt, originalTransactionId: id };
      }),
    )
    .onConflictDoNothing();
}
