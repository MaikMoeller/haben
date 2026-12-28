import { gebuchterAufwand } from "@haben/core";
import { and, eq, isNull, sql } from "drizzle-orm";
import { belegKategorieSql } from "../../db/beleg-kategorie.ts";
import { type Db, schema, type Tx } from "../../db/index.ts";

/** Ob der Beleg der Zeile storniert ist; seine offenen Weiterberechnungen sind damit entfallen */
export const documentCancelled = (documentId: typeof schema.documentRecharges.documentId | typeof schema.documents.id) =>
  sql<boolean>`exists (select 1 from ${schema.documentCancellations} c where c.document_id = ${documentId})`;

/**
 * Aufwand, der sich aus dem Beleg weiterberechnen lässt, in Cent (gebuchterAufwand). Null, wenn es keinen gibt: nicht
 * gebucht oder storniert, aus einem Umzug und deshalb ohne eigene Buchung, ein Anlagegut (seine Kosten zählen über die
 * Abschreibung) oder eine Gutschrift.
 */
export async function rechargeableCost(q: Db | Tx, documentId: string): Promise<number | null> {
  const { documents, journalEntries, journalLines } = schema;
  const lines = await q
    .select({ kontenrahmen: journalEntries.kontenrahmen, account: journalLines.account, debit: journalLines.debit, credit: journalLines.credit })
    .from(documents)
    .innerJoin(journalEntries, and(eq(journalEntries.sourceType, "document"), eq(journalEntries.sourceId, documents.id), isNull(journalEntries.reversesId)))
    .innerJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(
      and(
        eq(documents.id, documentId),
        sql`not ${documentCancelled(documents.id)}`,
        sql`${belegKategorieSql(documents.id, documents.category)} is distinct from 'anlage'`,
      ),
    );
  if (lines.length === 0) return null;
  const cost = gebuchterAufwand(lines, lines[0]!.kontenrahmen);
  return cost > 0 ? cost : null;
}
