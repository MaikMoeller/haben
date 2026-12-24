import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { cancelledIds } from "./cancelled-invoices.ts";
import type { ExternalReference } from "./external-reference.ts";
import type { Invoice } from "./invoices.ts";

/*
 * Folgekennung zur externen Referenz (#1315): Eine stornierte Rechnung behält ihre Referenz, denn sie ist festgeschrieben.
 * Die nächste Rechnung zur selben Bestellung trägt dieselbe Referenz mit dem nächsten Zähler (invoices.external_sequence),
 * aber nur, wenn die vorige storniert ist. Storniert heißt wie in der Rechnungsliste: Es gibt ein festgeschriebenes Storno;
 * eine Korrektur hebt die Rechnung nicht auf. Der Zähler bleibt in Haben, die REST-API nennt ihn nicht.
 */

/** Die jüngste Rechnung mit dieser Referenz (höchster Zähler) und ob sie storniert ist */
async function latestInvoice(reference: ExternalReference, q: Db | Tx) {
  const inv = schema.invoices;
  const [row] = await q
    .select({ invoice: inv, cancelled: sql<boolean>`${inv.id} in (${cancelledIds})` })
    .from(inv)
    .where(and(eq(inv.externalSource, reference.externalSource), eq(inv.externalId, reference.externalId)))
    .orderBy(desc(inv.externalSequence))
    .limit(1);
  return row;
}

/** Die jüngste Rechnung mit dieser Referenz, auch eine stornierte */
export async function findInvoiceByReference(reference: ExternalReference): Promise<Invoice | null> {
  return (await latestInvoice(reference, db))?.invoice ?? null;
}

/** Die Rechnung, die für diese Referenz gilt; null, wenn es keine gibt oder die jüngste storniert ist und eine neue sie tragen darf */
export async function activeInvoiceByReference(reference: ExternalReference): Promise<Invoice | null> {
  const latest = await latestInvoice(reference, db);
  return latest && !latest.cancelled ? latest.invoice : null;
}

/**
 * Referenz und Zähler für einen neuen Entwurf (insertDraft). Gilt die jüngste Rechnung noch, bleibt es bei ihrem Zähler: Der
 * eindeutige Index invoices_external_ref lehnt den Entwurf dann ab, ebenso den zweiten von zwei gleichzeitigen, die nach dem
 * Storno denselben nächsten Zähler nehmen.
 */
export async function withExternalSequence<T extends Partial<Pick<Invoice, "externalSource" | "externalId">>>(tx: Tx, extra: T) {
  const { externalSource, externalId } = extra;
  if (!externalSource || !externalId) return extra;
  const latest = await latestInvoice({ externalSource, externalId }, tx);
  return { ...extra, externalSequence: latest ? latest.invoice.externalSequence + (latest.cancelled ? 1 : 0) : 0 };
}

/** Je Quelle die ID der jüngsten Rechnung zu dieser Kennung, für die Suche nach der Referenz über die REST-API */
export async function latestInvoiceIds(externalId: string): Promise<Set<string>> {
  const inv = schema.invoices;
  const rows = await db
    .selectDistinctOn([inv.externalSource], { id: inv.id })
    .from(inv)
    .where(eq(inv.externalId, externalId))
    .orderBy(inv.externalSource, desc(inv.externalSequence));
  return new Set(rows.map((row) => row.id));
}
