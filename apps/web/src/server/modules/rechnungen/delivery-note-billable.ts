import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { billedByConfirmation } from "./confirmation-invoiced.ts";
import { invoicesNaming, invoicesOfNotes, onInvoice } from "./delivery-note-billed.ts";
import { activeDeliveryNote } from "./delivery-note-changes.ts";
import { deliveredByConfirmation } from "./delivery-notes.ts";
import { cancellationsAndReplacements } from "./delivery-notes-list.ts";

/*
 * Welche Lieferscheine sich abrechnen lassen (#3546): festgeschrieben, weder storniert noch ersetzt, an einen Kunden aus den
 * Kontakten und noch auf keiner Rechnung. Rechnet jemand über die Auftragsbestätigung ab, steht kein Lieferschein an den
 * Positionen; dann entscheidet die Menge: Geliefertes, das dort schon berechnet ist, ist nicht mehr abrechenbar.
 */

const notes = schema.deliveryNotes;
const confirmations = schema.orderConfirmations;

const columns = {
  id: notes.id,
  number: notes.number,
  contactId: notes.contactId,
  invoiceId: notes.invoiceId,
  confirmationId: notes.orderConfirmationId,
  document: notes.document,
};

export async function notesById(q: Db | Tx, ids: string[]) {
  return q.select(columns).from(notes).where(inArray(notes.id, ids));
}

export type BillingNote = Awaited<ReturnType<typeof notesById>>[number];

const key = (confirmationId: string, position: number) => `${confirmationId}:${position}`;

/** Geliefert und noch nicht berechnet, je `${bestätigung}:${position}` */
async function openDeliveries(q: Db | Tx, confirmationIds: string[]): Promise<Map<string, number>> {
  const open = await deliveredByConfirmation(q, confirmationIds);
  for (const [at, quantity] of await billedByConfirmation(q, confirmationIds)) open.set(at, (open.get(at) ?? 0) - quantity);
  return open;
}

/**
 * Grund je Lieferschein, warum er sich nicht abrechnen lässt; ohne Grund fehlt er. Mit `together` stehen alle auf einer
 * Rechnung: Dann zählen ihre Mengen an derselben Position zusammen.
 */
export async function billingProblems(q: Db | Tx, list: BillingNote[], together: boolean): Promise<Map<string, string>> {
  const ids = list.map((note) => note.id);
  const confirmationIds = [...new Set(list.flatMap((note) => note.confirmationId ?? []))];
  const [{ cancelled, replacedBy }, linked, named, open] = await Promise.all([
    cancellationsAndReplacements(ids, q),
    invoicesOfNotes(q, ids),
    invoicesNaming(q, list),
    openDeliveries(q, confirmationIds),
  ]);
  const overBilled = (note: BillingNote) => {
    if (!note.confirmationId) return false;
    const lines = note.document.lines.map((line) => ({ at: key(note.confirmationId!, line.position), quantity: line.quantity }));
    const over = lines.some(({ at, quantity }) => quantity > (open.get(at) ?? 0));
    if (together) for (const { at, quantity } of lines) open.set(at, (open.get(at) ?? 0) - quantity);
    return over;
  };
  const problem = (note: BillingNote): string | null => {
    const name = `Lieferschein ${note.number}`;
    if (cancelled(note.id)) return `${name} ist storniert.`;
    const successor = replacedBy(note.id);
    if (successor) return `${name} ist durch ${successor.number} ersetzt.`;
    if (note.invoiceId) return `${name} gehört zu Rechnung ${note.document.reference?.number ?? ""}.`;
    if (!note.contactId) return `${name} hat keinen Kunden aus den Kontakten und lässt sich nicht abrechnen.`;
    const invoice = linked.get(note.id) ?? named.get(note.id);
    if (invoice) return `${name} steht schon auf ${onInvoice(invoice)}.`;
    return overBilled(note)
      ? `${name} ist über die Auftragsbestätigung ${note.document.reference?.number ?? ""} schon ganz oder teilweise berechnet. Rechne den Rest dort ab.`
      : null;
  };
  return new Map(
    list.flatMap((note) => {
      const reason = problem(note);
      return reason ? [[note.id, reason] as const] : [];
    }),
  );
}

/** Abrechenbare Lieferscheine, je Kunde nach Lieferdatum; mit `id` nur dieser eine */
export async function billableDeliveryNotes(filter: { id?: string } = {}) {
  const rows = await db
    .select({ ...columns, customer: schema.contacts.name })
    .from(notes)
    .innerJoin(schema.contacts, eq(schema.contacts.id, notes.contactId))
    .leftJoin(confirmations, eq(confirmations.id, notes.orderConfirmationId))
    .where(
      and(
        isNull(notes.invoiceId),
        activeDeliveryNote("delivery_notes"),
        filter.id ? eq(notes.id, filter.id) : undefined,
        // Am Angebot abgerechnet (Rechnung aus dem Angebot, Abschlag oder Schlussrechnung): nicht noch einmal über die Lieferung
        sql`not exists (select 1 from quotes q where q.id = ${confirmations.quoteId} and (q.invoice_id is not null
          or exists (select 1 from invoices i where i.quote_id = q.id and i.kind = 'rechnung' and i.id not in (${cancelledIds}))))`,
      ),
    )
    .orderBy(asc(schema.contacts.name), asc(notes.contactId), sql`${notes.document} ->> 'deliveryDate'`, asc(notes.number));
  const problems = await billingProblems(db, rows, false);
  return rows
    .filter((row) => !problems.has(row.id))
    .map((row) => ({
      id: row.id,
      number: row.number,
      contactId: row.contactId!,
      customer: row.customer,
      deliveryDate: row.document.deliveryDate,
      confirmationNumber: row.confirmationId ? (row.document.reference?.number ?? null) : null,
    }));
}

/** Warum sich ein festgeschriebener Lieferschein nicht abrechnen lässt, für seine Seite; null, wenn es geht */
export async function billingState(id: string): Promise<{ billable: boolean; reason: string | null }> {
  if ((await billableDeliveryNotes({ id })).length > 0) return { billable: true, reason: null };
  const reason = (await billingProblems(db, await notesById(db, [id]), false)).get(id);
  return { billable: false, reason: reason ?? "Das Angebot zu diesem Lieferschein ist schon am Angebot abgerechnet." };
}
