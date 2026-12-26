import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { lineBillsConfirmation } from "./delivery-note-billed.ts";
import { correctedQuantities } from "./korrektur-menge.ts";
import { firstCreated, firstIssueDate } from "./predecessors.ts";

/** Lieferdatum des Lieferscheins, den eine Zeile abrechnet (#3546): Auf einer Sammelrechnung ist es genauer als ihr Zeitraum */
const noteDate = sql`(select (dn.document ->> 'deliveryDate')::date from delivery_notes dn where dn.id = invoice_lines.delivery_note_id)`;

/** Berechnete Menge je Position: auf festgeschriebenen Rechnungen und in Entwürfen getrennt, in `perInvoice` je Rechnung mit ihrer Leistung */
export async function invoicedByPosition(q: Db | Tx, confirmationId: string, exceptInvoiceId?: string) {
  const l = schema.invoiceLines;
  const inv = schema.invoices;
  const rows = await q
    .select({
      invoiceId: inv.id,
      deliveryNoteId: l.deliveryNoteId,
      position: sql<number>`${l.confirmationPosition}`,
      status: inv.status,
      quantity: sql<string>`sum(${l.quantity})`,
      from: sql<string>`coalesce(${noteDate}, ${inv.serviceFrom}, ${inv.serviceTo}, ${firstIssueDate(sql`${inv.id}`)})`,
      to: sql<string>`coalesce(${noteDate}, ${inv.serviceTo}, ${inv.serviceFrom}, ${firstIssueDate(sql`${inv.id}`)})`,
      createdAt: firstCreated(sql`${inv.id}`),
    })
    .from(l)
    .innerJoin(inv, eq(inv.id, l.invoiceId))
    .where(
      and(
        lineBillsConfirmation(confirmationId),
        eq(inv.kind, "rechnung"),
        isNotNull(l.confirmationPosition),
        sql`${inv.id} not in (${cancelledIds})`,
        exceptInvoiceId ? ne(inv.id, exceptInvoiceId) : undefined,
      ),
    )
    .groupBy(l.confirmationPosition, inv.id, l.deliveryNoteId);
  const corrected = await correctedQuantities(q, confirmationId);
  const perInvoice = rows.map(({ invoiceId, deliveryNoteId, status: _, quantity, ...row }) => {
    const change = corrected
      .filter((c) => c.invoiceId === invoiceId && c.position === row.position && c.deliveryNoteId === deliveryNoteId)
      .reduce((sum, c) => sum + c.quantity, 0);
    return { ...row, invoiceId, deliveryNoteId, quantity: Math.max(0, Number(quantity) + change) };
  });
  const final = new Map<number, number>();
  const drafts = new Map<number, number>();
  rows.forEach(({ position, status }, i) => {
    const sums = status === "draft" ? drafts : final;
    sums.set(position, (sums.get(position) ?? 0) + perInvoice[i]!.quantity);
  });
  return { final, drafts, perInvoice };
}
