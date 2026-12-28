import { resolveOwnAccount, zeilenImKontenrahmen, type Kontenrahmen, type OwnAccountParent, type PostingLine } from "@haben/core";
import { eq } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { type Books, LedgerError, post } from "./ledger.ts";

/** Gegenbuchung zu den Zeilen einer Buchung: Soll und Haben getauscht */
function reverseLines(lines: PostingLine[]): PostingLine[] {
  // Die Bemessungsgrundlage trägt ihr Vorzeichen selbst (#542) und dreht sich mit
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit, ...(l.basis != null ? { basis: -l.basis } : {}) }));
}

/**
 * Gegenbuchung zu den Zeilen einer Buchung im Kontenrahmen `von`, gebucht im eingestellten Kontenrahmen `nach`. Nach einem
 * Wechsel zum Jahreswechsel (Storno einer Bareinnahme, Aufheben einer Ausbuchung aus dem Vorjahr) mit den Konten derselben
 * Rolle im neuen Rahmen (kontoImKontenrahmen); die alten Kontonummern bedeuteten dort etwas anderes. Lässt sich ein Konto
 * nicht eindeutig übertragen, geht die Gegenbuchung nicht. `eigene` sind die eigenen Konten in `von`: Im anderen Rahmen gibt es
 * sie nicht, dort gilt das Konto ihrer Elternkategorie.
 */
export function reverseLinesIn(
  von: Kontenrahmen,
  nach: Kontenrahmen,
  lines: PostingLine[],
  eigene: ReadonlyMap<string, OwnAccountParent> = new Map(),
): PostingLine[] {
  const eingebaut = von === nach ? lines : lines.map((l) => ({ ...l, account: resolveOwnAccount(von, l.account, eigene) }));
  const uebertragen = zeilenImKontenrahmen(von, nach, eingebaut);
  if (!uebertragen) {
    throw new LedgerError(
      `Die Buchung ist im Kontenrahmen ${von} gebucht, eingestellt ist jetzt ${nach}; nicht jedes Konto hat dort eine eindeutige Entsprechung. Stornieren geht nach dem Wechsel deshalb nicht.`,
    );
  }
  return reverseLines(uebertragen);
}

/**
 * Hebt eine Buchung am selben Tag auf, mit ihren Konten und ihrer Herkunft: Eine Homeoffice-Pauschale von vor #2015 steht auf
 * dem Konto des Arbeitszimmers, ihr Storno bucht dorthin zurück und nicht auf das heutige Konto
 */
export async function postReversalOf(tx: Tx, books: Books, entryId: string, sourceId?: string): Promise<string> {
  const [entry] = await tx.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, entryId));
  if (!entry) throw new LedgerError("Die Buchung zum Storno fehlt.");
  const l = schema.journalLines;
  const lines = await tx
    .select({ account: l.account, debit: l.debit, credit: l.credit, taxCode: l.taxCode, basis: l.basis, kost1: l.kost1, kost2: l.kost2 })
    .from(l)
    .where(eq(l.entryId, entry.id));
  return post(tx, books, {
    date: entry.date,
    description: `Storno: ${entry.description}`,
    sourceType: entry.sourceType,
    sourceId: sourceId ?? entry.sourceId,
    reversesId: entry.id,
    lines: reverseLinesIn(
      entry.kontenrahmen as Kontenrahmen,
      books.kontenrahmen,
      lines.map((line) => ({ ...line, taxCode: line.taxCode as PostingLine["taxCode"] })),
    ),
  });
}
