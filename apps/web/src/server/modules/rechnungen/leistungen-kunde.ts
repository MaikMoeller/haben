import { and, asc, eq, ne } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";

/*
 * Leistungseinträge (#417) und Weiterberechnungen (#1519) gehören dem Kunden, für den sie erfasst sind; „Abrechnen“
 * verknüpft sie mit einem Entwurf an ihn (invoice_id). Ginge der Entwurf an einen anderen Kunden, wären sie nach dem
 * Festschreiben dort abgerechnet und durch haben_reject_billed_service_entry bzw. haben_reject_billed_document_recharge
 * gesperrt. Einen Kundenwechsel lehnt updateDraft deshalb ab; finalizeIssues meldet Entwürfe, die schon vorher umgestellt
 * wurden.
 */

/** Was am Entwurf hängen kann: wie es heißt und wo sich sein Kunde ändern lässt */
const LINKED = [
  { table: schema.serviceEntries, was: "Leistungen", wo: "an den Einträgen" },
  { table: schema.documentRecharges, was: "Weiterberechnungen", wo: "an den Weiterberechnungen" },
] as const;

/** Je Art die Kunden, deren Zeilen am Entwurf hängen, außer dem angegebenen; leer, wenn alle ihm gehören */
async function foreignLinks(q: Db | Tx, invoiceId: string, contactId: string | null): Promise<{ satz: string; wo: string }[]> {
  const found = [];
  for (const { table, was, wo } of LINKED) {
    const rows = await q
      .selectDistinct({ name: schema.contacts.name })
      .from(table)
      .innerJoin(schema.contacts, eq(schema.contacts.id, table.contactId))
      .where(and(eq(table.invoiceId, invoiceId), contactId ? ne(table.contactId, contactId) : undefined))
      .orderBy(asc(schema.contacts.name));
    if (rows.length > 0) found.push({ satz: `Der Entwurf enthält ${was} von ${rows.map((row) => row.name).join(", ")}`, wo });
  }
  return found;
}

/** Neuer Kunde am Entwurf (auch keiner): geht nur, wenn ihm alles Verknüpfte gehört */
export async function customerChangeProblem(tx: Tx, invoiceId: string, contactId: string | null): Promise<string | null> {
  const [foreign] = await foreignLinks(tx, invoiceId, contactId);
  return foreign ? `${foreign.satz}; für einen anderen Kunden den Entwurf löschen, ${foreign.wo} den Kunden ändern und neu abrechnen.` : null;
}

/** Vor dem Festschreiben: Verknüpftes eines anderen Kunden als dem der Rechnung */
export async function linkedCustomerIssues(q: Db | Tx, invoiceId: string, contactId: string | null): Promise<string[]> {
  const foreign = await foreignLinks(q, invoiceId, contactId);
  return foreign.map(({ satz, wo }) => `${satz}; diesen Kunden wählen oder den Entwurf löschen, ${wo} den Kunden ändern und neu abrechnen`);
}
