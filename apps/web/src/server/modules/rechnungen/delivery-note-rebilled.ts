import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { invoicedByPosition } from "./confirmation-invoiced.ts";
import { noteIdsOf } from "./delivery-note-billed.ts";
import { deliveredByConfirmation } from "./delivery-notes.ts";
import { billedDuring, type BilledSince, momentOf } from "./predecessors.ts";

/*
 * Lieferscheine, deren Rechnung storniert ist und deren Lieferung seitdem über die Auftragsbestätigung neu berechnet wurde
 * (#3546). Eine Rechnung dort nennt keinen Lieferschein, also entscheidet die Menge. Was neben der
 * stornierten Rechnung galt, auch als Vorgänger einer Ersatzrechnung, enthält die Lieferung nicht: Sie war belegt, die andere
 * Rechnung steht für andere Lieferungen oder rechnet im Voraus ab.
 */

type Lines = readonly { deliveryNoteId?: string | null; confirmationPosition?: number | null; quantity: number }[];

/** Von wann bis wann (ms) die zuletzt stornierte Rechnung eines Lieferscheins galt, die am frühesten stornierte zuerst; null ohne eine */
async function lastBilled(q: Db | Tx, noteIds: string[]): Promise<{ from: number; to: number } | null> {
  const l = schema.invoiceLines;
  const inv = schema.invoices;
  const storno = alias(inv, "storno");
  const rows = await q
    .selectDistinctOn([l.deliveryNoteId], { from: momentOf(sql`${inv.createdAt}`), to: momentOf(sql`${storno.createdAt}`) })
    .from(l)
    .innerJoin(inv, eq(inv.id, l.invoiceId))
    .innerJoin(storno, eq(storno.correctsId, inv.id))
    .where(and(inArray(l.deliveryNoteId, noteIds), eq(inv.kind, "rechnung"), eq(storno.kind, "storno"), eq(storno.status, "final")))
    .orderBy(l.deliveryNoteId, desc(storno.createdAt));
  return rows.toSorted((a, b) => a.to - b.to)[0] ?? null;
}

/** Rechnungen, die (oder deren Vorgänger) neben der stornierten galten, mit `locked_at` nur festgeschrieben: Sie stehen für andere Lieferungen */
export async function billedAlongside(
  q: Db | Tx,
  invoiceIds: string[],
  period: { from: number; to: number },
  since: BilledSince = "created_at",
): Promise<Set<string>> {
  if (invoiceIds.length === 0) return new Set();
  const inv = schema.invoices;
  const rows = await q
    .select({ id: inv.id })
    .from(inv)
    .where(and(inArray(inv.id, invoiceIds), billedDuring(sql`invoices.id`, period, since)));
  return new Set(rows.map((row) => row.id));
}

const sum = <T extends { quantity: number }>(rows: readonly T[]) => rows.reduce((total, row) => total + row.quantity, 0);

/** Was gegen einen neuen Entwurf mit diesen Positionen spricht, weil ihre Lieferung seit dem Storno neu berechnet ist */
export async function rebilledProblems(q: Db | Tx, lines: Lines): Promise<string[]> {
  const ids = noteIdsOf(lines);
  const period = await lastBilled(q, ids);
  if (!period) return [];
  const n = schema.deliveryNotes;
  const notes = await q.select({ id: n.id, number: n.number, confirmationId: n.orderConfirmationId, document: n.document }).from(n).where(inArray(n.id, ids));
  const confirmationIds = [...new Set(notes.flatMap((note) => note.confirmationId ?? []))];
  const delivered = await deliveredByConfirmation(q, confirmationIds);
  const problems: string[] = [];
  for (const confirmationId of confirmationIds) {
    const own = notes.filter((note) => note.confirmationId === confirmationId);
    const { perInvoice } = await invoicedByPosition(q, confirmationId);
    const alongside = await billedAlongside(q, [...new Set(perInvoice.map((row) => row.invoiceId))], period);
    const rebilled = (position: number) => {
      const ownDelivered = sum(own.flatMap((note) => note.document.lines.filter((line) => line.position === position)));
      const ownBilled = sum(lines.filter((line) => line.confirmationPosition === position && own.some((note) => note.id === line.deliveryNoteId)));
      const others = perInvoice.filter((row) => row.position === position);
      const later = others.filter((row) => !row.deliveryNoteId && !alongside.has(row.invoiceId));
      // Was die übrigen Rechnungen von den anderen Lieferungen lassen, können die späteren berechnen, ohne diese zu treffen
      const otherDeliveries = (delivered.get(`${confirmationId}:${position}`) ?? 0) - ownDelivered;
      const free = Math.max(0, otherDeliveries - (sum(others) - sum(later)));
      return ownBilled > 0 && sum(later) > free + Math.max(0, ownDelivered - ownBilled);
    };
    for (const note of own) {
      if (!note.document.lines.some((line) => rebilled(line.position))) continue;
      problems.push(
        `Lieferschein ${note.number} ist seit dem Storno über die Auftragsbestätigung ${note.document.reference?.number ?? ""} schon ganz oder teilweise berechnet; rechne einen offenen Rest dort ab`,
      );
    }
  }
  return problems;
}
