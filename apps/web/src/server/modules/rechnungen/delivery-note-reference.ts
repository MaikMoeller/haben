import { and, eq, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import type { ExternalReference } from "./external-reference.ts";

/* Externe Referenz eines Lieferscheins (#2433): derselbe Vorgang der Quelle ergibt nur einen Beleg. */

const drafts = schema.deliveryNoteDrafts;
const finals = schema.deliveryNotes;

export const byReference = (table: typeof drafts | typeof finals, reference: ExternalReference) =>
  and(eq(table.externalSource, reference.externalSource), eq(table.externalId, reference.externalId));

/** Entwurf oder festgeschriebener Lieferschein mit dieser externen Referenz */
export async function findDeliveryNoteByReference(reference: ExternalReference, q: Db | Tx = db): Promise<string | null> {
  const [draft] = await q.select({ id: drafts.id }).from(drafts).where(byReference(drafts, reference));
  if (draft) return draft.id;
  const [final] = await q.select({ id: finals.id }).from(finals).where(byReference(finals, reference));
  return final?.id ?? null;
}

/**
 * Sperre je externer Referenz, dann der Lieferschein dazu, falls es ihn schon gibt: Ein zweiter Aufruf, auch gleichzeitig,
 * liefert den vorhandenen; der eindeutige Index fängt den Rest
 */
export async function vorhandenZurReferenz(tx: Tx, reference: ExternalReference | undefined): Promise<string | null> {
  if (!reference) return null;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`haben.lieferscheine.${reference.externalSource}.${reference.externalId}`}))`);
  return findDeliveryNoteByReference(reference, tx);
}
