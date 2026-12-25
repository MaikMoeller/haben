import { and, asc, eq, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { lineBillsConfirmation } from "./delivery-note-billed.ts";
import { correctedQuantities } from "./korrektur-menge.ts";
import { momentOf } from "./predecessors.ts";

/** Lieferung einer Position, wie sie beim Festschreiben einer Rechnung bekannt war */
export interface KnownDelivery {
  position: number;
  quantity: number;
  /** Lieferdatum nach damaligem Stand */
  date: string;
  /** Der damalige Lieferschein und alle, die ihn seitdem ersetzen */
  noteIds: string[];
  /** Menge nach heutigem Stand: korrigiert, oder 0, wenn der Lieferschein storniert oder die Position entfallen ist */
  current: number;
}

/** Lieferungen der Bestätigung nach dem Stand der Lieferscheine zum Zeitpunkt `at` (ms) */
export async function deliveriesKnownAt(q: Db | Tx, confirmationId: string, at: number): Promise<KnownDelivery[]> {
  const n = schema.deliveryNotes;
  const c = schema.deliveryNoteCancellations;
  const notes = await q
    .select({
      id: n.id,
      replacesId: n.replacesId,
      document: n.document,
      created: momentOf(sql`${n.createdAt}`),
      cancelled: sql<number | null>`${momentOf(sql`${c.createdAt}`)}`,
    })
    .from(n)
    .leftJoin(c, eq(c.deliveryNoteId, n.id))
    .where(eq(n.orderConfirmationId, confirmationId))
    .orderBy(asc(n.createdAt));
  const successor = (id: string) => notes.find((note) => note.replacesId === id);
  /** Der Lieferschein und alle, die ihn nacheinander ersetzen */
  const chainFrom = (note: (typeof notes)[number]): typeof notes => {
    const next = successor(note.id);
    return next ? [note, ...chainFrom(next)] : [note];
  };
  return notes.flatMap((note) => {
    const next = successor(note.id);
    if (note.created >= at || (note.cancelled !== null && note.cancelled < at) || (next && next.created < at)) return [];
    const chain = chainFrom(note);
    const last = chain.at(-1)!;
    const current = new Map(last.cancelled === null ? last.document.lines.map((line) => [line.position, line.quantity] as const) : []);
    const known = { date: note.document.deliveryDate, noteIds: chain.map(({ id }) => id) };
    return note.document.lines.map(({ position, quantity }) => ({ position, quantity, current: current.get(position) ?? 0, ...known }));
  });
}

/** An der Bestätigung berechnete Menge je Position zum Zeitpunkt `at` (ms) samt Rechnungskorrekturen, ohne die Rechnung selbst */
export async function invoicedAt(q: Db | Tx, confirmationId: string, exceptInvoiceId: string, at: number): Promise<Map<number, number>> {
  const before = (alias: string) => sql`${momentOf(sql.raw(`${alias}.created_at`))} < ${at}::float8`;
  const l = schema.invoiceLines;
  const inv = schema.invoices;
  const rows = await q
    .select({ position: sql<number>`${l.confirmationPosition}`, quantity: sql<string>`sum(${l.quantity})` })
    .from(l)
    .innerJoin(inv, eq(inv.id, l.invoiceId))
    .where(
      and(
        lineBillsConfirmation(confirmationId),
        sql`${l.confirmationPosition} is not null and ${inv.kind} = 'rechnung' and ${inv.id} <> ${exceptInvoiceId} and ${before("invoices")}`,
        sql`not exists (select 1 from invoices s where s.corrects_id = invoices.id and s.kind = 'storno' and s.status = 'final' and ${before("s")})`,
      ),
    )
    .groupBy(l.confirmationPosition);
  const invoiced = new Map(rows.map((row) => [row.position, Number(row.quantity)]));
  for (const { invoiceId, position, quantity } of await correctedQuantities(q, confirmationId, at)) {
    if (invoiceId !== exceptInvoiceId) invoiced.set(position, (invoiced.get(position) ?? 0) + quantity);
  }
  return invoiced;
}
