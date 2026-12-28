import { inArray } from "drizzle-orm";
import { type KontaktReferenzen, type KontaktReferenzQuelle, referenzenNachKundenwechsel } from "../../../lib/referenzen.ts";
import { type Db, db, schema, type Tx } from "../../db/index.ts";

/**
 * Bestellung und Vertrag eines Entwurfs oder einer Vorlage, die über die REST-API einen anderen Kunden bekommt (#688), wie
 * beim Wählen des Kunden im Editor
 */
export async function referenzenFuerNeuenKunden(
  beleg: KontaktReferenzQuelle & { contactId: string | null },
  neuerKunde: string | null,
  q: Db | Tx = db,
): Promise<KontaktReferenzen> {
  const { id, buyerOrderReference, contractReference } = schema.contacts;
  const ids = [beleg.contactId, neuerKunde].filter((contactId) => contactId !== null);
  const kontakte = ids.length > 0 ? await q.select({ id, buyerOrderReference, contractReference }).from(schema.contacts).where(inArray(id, ids)) : [];
  const kontakt = (contactId: string | null) => kontakte.find((k) => k.id === contactId);
  return referenzenNachKundenwechsel(beleg, kontakt(beleg.contactId), kontakt(neuerKunde));
}
