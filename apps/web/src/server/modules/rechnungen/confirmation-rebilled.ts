import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { deliveriesKnownAt, invoicedAt, type KnownDelivery } from "./confirmation-known-deliveries.ts";
import { invoicedByPosition } from "./confirmation-invoiced.ts";
import { onInvoice } from "./delivery-note-billed.ts";
import { billedAlongside } from "./delivery-note-rebilled.ts";
import { orderState } from "./delivery-notes.ts";
import type { Invoice } from "./invoices.ts";
import { momentOf } from "./predecessors.ts";

/** Von wann bis wann (ms) die stornierte Rechnung galt und wann sie festgeschrieben wurde */
async function periodOf(q: Db | Tx, invoiceId: string): Promise<{ from: number; to: number; locked: number } | null> {
  const inv = schema.invoices;
  const storno = alias(inv, "storno");
  const [row] = await q
    .select({ from: momentOf(sql`${inv.createdAt}`), to: momentOf(sql`${storno.createdAt}`), locked: momentOf(sql`${inv.lockedAt}`) })
    .from(inv)
    .innerJoin(storno, and(eq(storno.correctsId, inv.id), eq(storno.kind, "storno"), eq(storno.status, "final")))
    .where(eq(inv.id, invoiceId));
  return row ?? null;
}

/**
 * Rechnungen, die neben dem Ersatz nicht zählen: andere Entwürfe zum selben Original, und Entwürfe zu einer Rechnung, die
 * schon eine andere ersetzt hat. Diese lassen sich nicht mehr festschreiben.
 */
async function competingReplacements(q: Db | Tx, originalId: string): Promise<string[]> {
  const inv = schema.invoices;
  const replaced = sql`${inv.status} = 'draft' and exists (select 1 from invoices f where f.replaces_invoice_id = invoices.replaces_invoice_id and f.status = 'final')`;
  const rows = await q
    .select({ id: inv.id })
    .from(inv)
    .where(or(eq(inv.replacesInvoiceId, originalId), replaced));
  return rows.map((row) => row.id);
}

/** Lieferdaten je Position auf allen Lieferscheinen, auch ersetzten und stornierten: Eine Rechnung nennt das Datum, das beim Berechnen galt */
async function deliveryDatesOf(q: Db | Tx, confirmationId: string) {
  const n = schema.deliveryNotes;
  const notes = await q.select({ document: n.document }).from(n).where(eq(n.orderConfirmationId, confirmationId));
  return notes.flatMap(({ document }) => document.lines.map(({ position }) => ({ position, date: document.deliveryDate })));
}

/**
 * Was an der Bestätigung berechnet ist, ohne andere Entwürfe zum selben Ersatz. Neben dem Original galt, was es (oder seinen
 * Vorgänger) schon vor dem Storno gab. `later` = erst seitdem berechnet, aus einem Lieferschein oder über die Bestätigung;
 * `changed` = über die Bestätigung nie gleichzeitig mit dem Original festgeschrieben: Ein Entwurf kann danach mehr aufnehmen.
 */
async function billedNow(q: Db | Tx, original: Invoice, confirmationId: string, period: { from: number; to: number; locked: number }) {
  const inv = schema.invoices;
  const replacements = await competingReplacements(q, original.id);
  const { perInvoice } = await invoicedByPosition(q, confirmationId);
  const billed = perInvoice.filter((row) => row.quantity > 0 && !replacements.includes(row.invoiceId));
  const ids = [...new Set(billed.map((row) => row.invoiceId))];
  const alongside = await billedAlongside(q, ids, period);
  const finalAlongside = await billedAlongside(q, ids, { from: period.locked, to: period.to }, "locked_at");
  const invoices =
    ids.length > 0 ? await q.select({ id: inv.id, number: inv.number, from: inv.serviceFrom, to: inv.serviceTo }).from(inv).where(inArray(inv.id, ids)) : [];
  return billed.map((row) => {
    const invoice = invoices.find(({ id }) => id === row.invoiceId)!;
    const later = !alongside.has(row.invoiceId);
    return { ...row, invoice, service: servicePeriodOf(invoice), later, changed: later || (row.deliveryNoteId === null && !finalAlongside.has(row.invoiceId)) };
  });
}

const sum = (rows: readonly { quantity: number }[]) => rows.reduce((total, row) => total + row.quantity, 0);

type Period = { from: string; to: string };
type Billed = Awaited<ReturnType<typeof billedNow>>;

/** Leistungszeitraum, den die Rechnung nennt; null ohne einen */
function servicePeriodOf({ from, to }: { from: string | null; to: string | null }): Period | null {
  const first = from ?? to;
  const last = to ?? from;
  return first !== null && last !== null ? { from: first, to: last } : null;
}

/**
 * Seit dem Storno über die Bestätigung berechnet und nicht erkennbar für eine andere Leistung. Erkennbar ist sie nur an
 * einem eigenen Leistungszeitraum neben dem des Originals, in dem nichts geliefert ist (nächster Monat eines Vertrags): Mit
 * Lieferungen darin kann es die des Originals mit berichtigtem Datum sein.
 */
function rebilledRows(rows: Billed, service: Period | null, deliveryDates: string[]): Billed {
  return rows.filter((row) => {
    if (!row.later || row.deliveryNoteId !== null) return false;
    const own = row.service;
    const separate = own !== null && service !== null && (own.from > service.to || own.to < service.from);
    return !separate || deliveryDates.some((date) => date >= own.from && date <= own.to);
  });
}

/**
 * Ist mit `quantity` von den Lieferungen `known`, die beim Festschreiben des Originals offen oder berechnet waren, mehr
 * berechnet als geliefert? Gezählt wird über den Lieferschein und seine Korrekturen; Rechnungen ohne Lieferschein zählen,
 * wenn es sie damals schon gab. Deckten die Lieferungen im Leistungszeitraum des Originals dessen Menge, gelten nur sie,
 * sonst war der Zeitraum geplant. Geliefert ist die heutige Menge: Ein seitdem stornierter Lieferschein deckt nichts mehr,
 * der neue nennt ihn nicht.
 */
function overKnown(original: Invoice, quantity: number, rows: Billed, known: KnownDelivery[], locked: number): boolean {
  const from = original.serviceFrom ?? original.serviceTo;
  const to = original.serviceTo ?? original.serviceFrom;
  const inPeriod = (first: string, last: string) => from !== null && to !== null && first >= from && last <= to;
  const inside = known.filter((d) => inPeriod(d.date, d.date));
  const byPeriod = sum(inside) >= quantity;
  const covered = byPeriod ? inside : known;
  const noteIds = new Set(covered.flatMap((d) => d.noteIds));
  const counted = rows.filter((row) =>
    row.deliveryNoteId === null ? row.createdAt < locked && (!byPeriod || inPeriod(row.from, row.to)) : noteIds.has(row.deliveryNoteId),
  );
  return sum(counted) + quantity > sum(covered.map((d) => ({ quantity: d.current })));
}

/**
 * Gegenstück zu `rebilledProblems` (#3546): Was gegen den Ersatz einer Rechnung zur Auftragsbestätigung spricht, weil ihre
 * Leistung seit dem Storno neu berechnet ist. Eine Rechnung über die Bestätigung nennt nicht, welche Teilmenge sie meint:
 * Jede seitdem angelegte über dieselbe Position gilt als Neuberechnung (#4077, `rebilledRows`). Neben einer Rechnung aus
 * einem Lieferschein entscheidet die Menge:
 * - Hat das Original nur berechnet, was beim Festschreiben geliefert und offen war, darf mit dem Ersatz nicht mehr berechnet
 *   sein als geliefert, insgesamt und von diesen Lieferungen (`overKnown`).
 * - Hat es im Voraus berechnet, gilt die bestätigte Menge, oder die gelieferte, wenn sie höher ist. Diese Grenze gilt auch
 *   für alles andere, was sich seit dem Storno geändert hat.
 * Was schon neben dem Original berechnet war, sperrt nicht, sonst ginge der Ersatz einer Vorausrechnung nicht mehr.
 */
export async function confirmationRebilledProblem(q: Db | Tx, original: Invoice): Promise<string | null> {
  const confirmationId = original.orderConfirmationId;
  if (!confirmationId) return null;
  const l = schema.invoiceLines;
  const own = await q
    .select({ position: sql<number>`${l.confirmationPosition}`, quantity: sql<string>`sum(${l.quantity})` })
    .from(l)
    .where(and(eq(l.invoiceId, original.id), isNotNull(l.confirmationPosition), isNull(l.deliveryNoteId)))
    .groupBy(l.confirmationPosition);
  const period = own.length > 0 ? await periodOf(q, original.id) : null;
  if (!period) return null;
  const billed = await billedNow(q, original, confirmationId, period);
  if (!billed.some((row) => row.changed)) return null;
  const { order } = await orderState(q, confirmationId);
  const known = await deliveriesKnownAt(q, confirmationId, period.locked);
  const deliveryDates = await deliveryDatesOf(q, confirmationId);
  const invoiced = await invoicedAt(q, confirmationId, original.id, period.locked);
  const service = servicePeriodOf({ from: original.serviceFrom, to: original.serviceTo });
  for (const line of own) {
    const { position } = line;
    const quantity = Number(line.quantity);
    const rows = billed.filter((row) => row.position === position);
    const changed = rows.filter((row) => row.changed);
    if (changed.length === 0) continue;
    const ordered = order.find((entry) => entry.position === position);
    const delivered = ordered?.delivered ?? 0;
    const knownHere = known.filter((d) => d.position === position);
    const dates = deliveryDates.filter((d) => d.position === position).map((d) => d.date);
    const rebilled = rebilledRows(rows, service, dates);
    const fromNotes = rows.filter((row) => row.later && row.deliveryNoteId !== null);
    const total = sum(rows) + quantity;
    const forDeliveries = quantity <= sum(knownHere) - (invoiced.get(position) ?? 0);
    const overDelivered = () => total > delivered || overKnown(original, quantity, rows, knownHere, period.locked);
    const twice = rebilled.length > 0 || (forDeliveries && fromNotes.length > 0 && overDelivered());
    if (total <= Math.max(ordered?.quantity ?? 0, delivered) && !twice) continue;
    const { deliveryNoteId, invoice } = rebilled[0] ?? fromNotes[0] ?? changed[0]!;
    const way = deliveryNoteId
      ? "Die Lieferung ist seit dem Storno schon über einen Lieferschein"
      : "Die Leistung ist seit dem Storno schon über die Auftragsbestätigung";
    return `${way} auf ${onInvoice(invoice)} berechnet; rechne einen offenen Rest an der Auftragsbestätigung ab`;
  }
  return null;
}
