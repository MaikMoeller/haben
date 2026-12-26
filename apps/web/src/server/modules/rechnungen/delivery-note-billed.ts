import { and, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";

/*
 * Welche Rechnung einen Lieferschein abrechnet (#3546). Der Bezug steht je Position in invoice_lines.delivery_note_id.
 * Berechnet ist ein Lieferschein, sobald eine Position einer Rechnung auf ihn zeigt, auch im Entwurf; nach dem Löschen des
 * Entwurfs oder dem Storno der Rechnung ist er wieder offen.
 */

const inv = schema.invoices;
const l = schema.invoiceLines;

/** Eine Sperre für Lieferscheine: Festschreiben, Storno, Korrektur und Abrechnen warten aufeinander */
export const lockDeliveryNotes = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.lieferscheine'))`);

/** Eine Sperre für Rechnungen zur Bestätigung; Reihenfolge überall: Bestätigungen, Lieferscheine, Angebote */
export const lockConfirmationBilling = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.auftragsbestaetigung-rechnung'))`);

/** Verschiedene Lieferscheine der Positionen */
export const noteIdsOf = (lines: readonly { deliveryNoteId?: string | null }[]): string[] => [
  ...new Set(lines.flatMap((line) => (line.deliveryNoteId ? [line.deliveryNoteId] : []))),
];

export async function hasDeliveryNoteLines(q: Db | Tx, invoiceId: string): Promise<boolean> {
  const [row] = await q
    .select({ id: l.id })
    .from(l)
    .where(and(eq(l.invoiceId, invoiceId), sql`${l.deliveryNoteId} is not null`))
    .limit(1);
  return row !== undefined;
}

/** Rechnung oder Entwurf (ohne Nummer), auf dem ein Lieferschein steht */
export interface BilledOn {
  id: string;
  number: string | null;
}

/** „Rechnung RE-2026-001“ oder „einem Rechnungsentwurf“ nach „auf“ */
export const onInvoice = (invoice: { number: string | null }) => (invoice.number ? `Rechnung ${invoice.number}` : "einem Rechnungsentwurf");

/** Rechnung oder Entwurf je Lieferschein, ohne stornierte und ohne `exceptInvoiceId` */
export async function invoicesOfNotes(q: Db | Tx, noteIds: string[], exceptInvoiceId?: string | null): Promise<Map<string, BilledOn>> {
  if (noteIds.length === 0) return new Map();
  const rows = await q
    .select({ noteId: l.deliveryNoteId, id: inv.id, number: inv.number })
    .from(l)
    .innerJoin(inv, eq(inv.id, l.invoiceId))
    .where(
      and(
        inArray(l.deliveryNoteId, noteIds),
        eq(inv.kind, "rechnung"),
        sql`${inv.id} not in (${cancelledIds})`,
        exceptInvoiceId ? ne(inv.id, exceptInvoiceId) : undefined,
      ),
    );
  return new Map(rows.map(({ noteId, ...invoice }) => [noteId!, invoice]));
}

/**
 * SQL: Die Rechnung rechnet über diese Auftragsbestätigung ab, als Rechnung zur Bestätigung (#2828) oder mit einem ihrer
 * Lieferscheine. `invoice` ist der Tabellenname oder Alias der Rechnung in der Abfrage.
 */
export const billsConfirmation = (confirmationId: SQL, invoice = "invoices") => sql`(${sql.raw(invoice)}.order_confirmation_id = ${confirmationId}
  or exists (select 1 from invoice_lines dl join delivery_notes dn on dn.id = dl.delivery_note_id
              where dl.invoice_id = ${sql.raw(invoice)}.id and dn.order_confirmation_id = ${confirmationId}))`;

/** SQL: Auftragsbestätigung einer Rechnungszeile, die ihres Lieferscheins, sonst die der Rechnung; ein freier Lieferschein hat keine */
export const confirmationOfLine = sql<string | null>`case when invoice_lines.delivery_note_id is null then invoices.order_confirmation_id
  else (select dn.order_confirmation_id from delivery_notes dn where dn.id = invoice_lines.delivery_note_id) end`;

export const lineBillsConfirmation = (confirmationId: string) => sql`${confirmationOfLine} = ${confirmationId}`;

/** Auftragsbestätigungen, über die eine Rechnung abrechnet */
export async function confirmationsOfInvoice(q: Db | Tx, invoiceId: string): Promise<string[]> {
  const oc = schema.orderConfirmations;
  const rows = await q.select({ id: oc.id }).from(oc).innerJoin(inv, billsConfirmation(sql`order_confirmations.id`)).where(eq(inv.id, invoiceId));
  return rows.map((row) => row.id);
}

export type DeliveryNoteRefs = ReadonlyMap<string, { number: string; deliveryDate: string }>;

/** Nummer und Lieferdatum der Lieferscheine an diesen Positionen, für Blatt, E-Rechnung und Editor */
export async function deliveryNoteRefs(q: Db | Tx, lines: readonly { deliveryNoteId?: string | null }[]): Promise<DeliveryNoteRefs> {
  const ids = noteIdsOf(lines);
  if (ids.length === 0) return new Map();
  const n = schema.deliveryNotes;
  const rows = await q
    .select({ id: n.id, number: n.number, deliveryDate: sql<string>`${n.document} ->> 'deliveryDate'` })
    .from(n)
    .where(inArray(n.id, ids));
  return new Map(rows.map(({ id, ...ref }) => [id, ref]));
}

/**
 * Rechnung an denselben Kunden, die die Nummer als Lieferscheinnummer (BT-16) trägt: von Hand oder über die REST-API
 * eingetragen, ohne Bezug an den Positionen. Auch sie rechnet den Lieferschein ab. Schlüssel ist die Id des Lieferscheins.
 */
export async function invoicesNaming(
  q: Db | Tx,
  notes: { id: string; number: string; contactId: string | null }[],
  finalOnly = false,
): Promise<Map<string, BilledOn>> {
  if (notes.length === 0) return new Map();
  const rows = await q
    .select({ named: inv.despatchAdviceReference, contactId: inv.contactId, id: inv.id, number: inv.number })
    .from(inv)
    .where(
      and(
        inArray(
          inv.despatchAdviceReference,
          notes.map((note) => note.number),
        ),
        eq(inv.kind, "rechnung"),
        finalOnly ? eq(inv.status, "final") : undefined,
        sql`${inv.id} not in (${cancelledIds})`,
      ),
    );
  return new Map(
    notes.flatMap((note) => {
      const row = rows.find((r) => r.named === note.number && r.contactId === note.contactId);
      return row ? [[note.id, { id: row.id, number: row.number }] as const] : [];
    }),
  );
}
