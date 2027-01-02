import { and, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import { DeliveryNoteError, DeliveryNoteLockedError } from "./delivery-note-error.ts";
import { getDeliveryNote } from "./delivery-notes-read.ts";
import { finalizeDeliveryNote } from "./delivery-notes.ts";

/*
 * Festschreiben eines Lieferschein-Entwurfs über die REST-API (#3646), etwa aus einer Warenwirtschaft, die nach der
 * Rechnung das Paket packt. Wie beim Rechnungsentwurf (external-finalize.ts) nur Entwürfe der einen Quelle, für die das
 * Token in Haben freigegeben ist, hier nur Lieferscheine zu einer Rechnung. Lieferscheine ohne Rechnung, Storno und
 * Korrektur (ein Korrekturentwurf trägt keine externe Referenz) bleiben in Haben, ebenso das Festschreiben zu einer
 * stornierten Rechnung: Dort soll ein Mensch entscheiden, ob noch geliefert wird. Gebucht wird nichts.
 *
 * Quelle und Rechnung eines Lieferscheins ändern sich nie; den Inhalt prüft finalizeDeliveryNote unter der Sperre, das
 * Storno der Rechnung assertNichtStorniert in derselben Transaktion.
 */

export type ExternalDeliveryFinalizeResult =
  | { ok: true; finalized: boolean }
  | { ok: false; code: "not_found" | "forbidden" | "unprocessable"; message: string };

const refused = (code: "not_found" | "forbidden" | "unprocessable", message: string): ExternalDeliveryFinalizeResult => ({ ok: false, code, message });

/**
 * Die Sperre auf die Rechnung wartet auf ein laufendes Storno (cancelInvoice sperrt sie zuerst) und hält ein neues auf,
 * bis der Lieferschein festgeschrieben ist
 */
async function assertNichtStorniert(tx: Tx, invoiceId: string) {
  const inv = schema.invoices;
  await tx.select({ id: inv.id }).from(inv).where(eq(inv.id, invoiceId)).for("key share");
  const [storno] = await tx
    .select({ id: inv.id })
    .from(inv)
    .where(and(eq(inv.id, invoiceId), sql`${inv.id} in (${cancelledIds})`))
    .limit(1);
  if (storno) throw new DeliveryNoteError("Die Rechnung ist storniert. Den Lieferschein dazu schreibst du nur in Haben fest.");
}

/** Idempotent: Ein festgeschriebener Lieferschein bleibt, wie er ist, auch wenn ein gleichzeitiger Aufruf schneller war */
export async function finalizeExternalDeliveryNote(actor: string, id: string, source: string): Promise<ExternalDeliveryFinalizeResult> {
  const note = await getDeliveryNote(id);
  if (!note) return refused("not_found", "Lieferschein nicht gefunden.");
  if (!note.externalSource) {
    return refused("unprocessable", "Über die API werden nur Lieferscheine mit externer Referenz (externalSource) festgeschrieben.");
  }
  if (note.externalSource !== source) {
    return refused("forbidden", `Dieses Token darf nur Lieferscheine der Quelle „${source}“ festschreiben, dieser kommt aus „${note.externalSource}“.`);
  }
  if (!note.invoice) return refused("unprocessable", "Über die API werden nur Lieferscheine zu einer Rechnung festgeschrieben.");
  if (note.status !== "draft") return { ok: true, finalized: false };
  const invoiceId = note.invoice.id;
  try {
    await finalizeDeliveryNote(actor, id, undefined, (tx) => assertNichtStorniert(tx, invoiceId));
  } catch (error) {
    if (error instanceof DeliveryNoteLockedError) return { ok: true, finalized: false };
    if (error instanceof DeliveryNoteError) return refused("unprocessable", error.message);
    throw error;
  }
  return { ok: true, finalized: true };
}
