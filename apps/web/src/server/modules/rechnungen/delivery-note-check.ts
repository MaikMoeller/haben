import { eq, inArray } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { hasDeliveryNoteLines, invoicesNaming, invoicesOfNotes, lockDeliveryNotes, noteIdsOf, onInvoice } from "./delivery-note-billed.ts";
import { cancellationsAndReplacements } from "./delivery-notes-list.ts";
import { rebilledProblems } from "./delivery-note-rebilled.ts";
import { InvoiceError } from "./invoice-error.ts";

/* Bezug der Rechnungspositionen auf Lieferscheine prüfen (#3546), beim Speichern und beim Festschreiben */

type Checked = { id: string | null; kind: string; contactId: string | null; correctsId?: string | null };
type NoteLines = readonly { deliveryNoteId?: string | null }[];

/**
 * Was gegen die Lieferscheine an den Positionen spricht: Jeder ist festgeschrieben und gilt noch, geht an den Kunden der
 * Rechnung und steht auf keiner anderen. Eine Korrektur nennt nur Lieferscheine der korrigierten Rechnung.
 */
export async function deliveryNoteProblems(q: Db | Tx, invoice: Checked, lines: NoteLines): Promise<string[]> {
  const ids = noteIdsOf(lines);
  if (ids.length === 0) return [];
  if (invoice.kind !== "rechnung") {
    const original = invoice.correctsId
      ? await q
          .select({ deliveryNoteId: schema.invoiceLines.deliveryNoteId })
          .from(schema.invoiceLines)
          .where(eq(schema.invoiceLines.invoiceId, invoice.correctsId))
      : [];
    const known = noteIdsOf(original);
    return ids.every((id) => known.includes(id)) ? [] : ["Ein Lieferschein der Positionen steht nicht auf der korrigierten Rechnung"];
  }
  const n = schema.deliveryNotes;
  const [notes, billed, { cancelled, replacedBy }] = await Promise.all([
    q.select({ id: n.id, number: n.number, contactId: n.contactId }).from(n).where(inArray(n.id, ids)),
    invoicesOfNotes(q, ids, invoice.id),
    cancellationsAndReplacements(ids, q),
  ]);
  // Von Hand eingetragene Nummern (BT-16) zählen erst festgeschrieben: Ein fremder Entwurf soll das Speichern hier nicht sperren
  const named = await invoicesNaming(q, notes, true);
  const byId = new Map(notes.map((note) => [note.id, note]));
  return ids.flatMap((id) => {
    const note = byId.get(id);
    if (!note) return ["Lieferschein nicht gefunden"];
    const name = `Lieferschein ${note.number}`;
    if (cancelled(id)) return [`${name} ist storniert`];
    const successor = replacedBy(id);
    if (successor) return [`${name} ist durch ${successor.number} ersetzt; rechne ${successor.number} neu ab`];
    if (note.contactId !== invoice.contactId) return [`${name} geht an einen anderen Kunden als die Rechnung`];
    const other = billed.get(id) ?? named.get(id);
    return other ? [`${name} steht schon auf ${onInvoice(other)}`] : [];
  });
}

/** Vor allen anderen Sperren, sobald der gespeicherte oder der neue Stand einen Lieferschein nennt; Storno und Korrektur belegen keinen */
export async function lockForNotes(tx: Tx, invoiceId: string | null, lines: NoteLines) {
  if (noteIdsOf(lines).length > 0 || (invoiceId && (await hasDeliveryNoteLines(tx, invoiceId)))) await lockDeliveryNotes(tx);
}

/** Beim Speichern; ein neuer Entwurf nimmt auch keine Lieferung, die seit dem Storno über die Bestätigung berechnet ist. Danach zählt er dort selbst mit */
export async function assertDeliveryNotes(tx: Tx, invoice: Checked, lines: Parameters<typeof rebilledProblems>[1]) {
  const found = await deliveryNoteProblems(tx, invoice, lines);
  const isNew = invoice.id === null && invoice.kind === "rechnung" && noteIdsOf(lines).length > 0;
  const problems = found.length === 0 && isNew ? await rebilledProblems(tx, lines) : found;
  if (problems.length > 0) throw new InvoiceError(`${problems.join(", ")}.`);
}

/**
 * Lieferscheinnummer (BT-16) beim Speichern: Verlassen die Positionen eines Lieferscheins den Entwurf, nennt er auch dessen
 * Nummer nicht mehr. Sonst gälte der Lieferschein weiter als abgerechnet (`invoicesNaming`).
 */
export async function referenceAfterRelease(
  tx: Tx,
  invoiceId: string,
  input: { despatchAdviceReference?: string | undefined; lines: NoteLines },
): Promise<string> {
  const reference = input.despatchAdviceReference ?? "";
  if (!reference) return reference;
  const l = schema.invoiceLines;
  const n = schema.deliveryNotes;
  const stored = await tx.selectDistinct({ id: n.id, number: n.number }).from(l).innerJoin(n, eq(n.id, l.deliveryNoteId)).where(eq(l.invoiceId, invoiceId));
  const kept = noteIdsOf(input.lines);
  return stored.some((note) => note.number === reference && !kept.includes(note.id)) ? "" : reference;
}
