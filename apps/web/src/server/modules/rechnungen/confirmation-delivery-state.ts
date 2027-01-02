import { deliveryRemainder } from "@haben/core";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { invoicesOfConfirmation } from "./confirmation-invoice.ts";
import { invoicedByPosition } from "./confirmation-invoiced.ts";
import { listDeliveryNotes } from "./delivery-notes-read.ts";
import { orderState } from "./delivery-notes.ts";
import { referencesOfDocument } from "./order-references.ts";

const drafts = schema.deliveryNoteDrafts;
const confirmations = schema.orderConfirmations;

/**
 * Lieferstand einer Bestätigung (#2433): je Position bestätigt, geliefert (nur festgeschriebene Lieferscheine), in
 * Entwürfen und offen, dazu die Bezüge auf Angebot, Lieferscheine und die Rechnungen zum Angebot. null ohne Bestätigung.
 */
export async function confirmationDeliveryState(confirmationId: string) {
  const [exists] = await db.select({ id: confirmations.id, quoteId: confirmations.quoteId }).from(confirmations).where(eq(confirmations.id, confirmationId));
  if (!exists) return null;
  const [{ confirmation, order, cancelled }, draftRows, notes, invoiced] = await Promise.all([
    orderState(db, confirmationId),
    // Ein Korrekturentwurf ersetzt einen Lieferschein und zählt nicht zusätzlich als Entwurf (#2711)
    db
      .select({ lines: drafts.lines })
      .from(drafts)
      .where(and(eq(drafts.orderConfirmationId, confirmationId), isNull(drafts.replacesId))),
    listDeliveryNotes({ confirmationId }),
    invoicedByPosition(db, confirmationId),
  ]);
  const inDrafts = new Map<number, number>();
  for (const { lines } of draftRows) for (const line of lines) inDrafts.set(line.position, (inDrafts.get(line.position) ?? 0) + line.quantity);
  const [quote] = exists.quoteId
    ? await db.select({ id: schema.quotes.id, number: schema.quotes.number }).from(schema.quotes).where(eq(schema.quotes.id, exists.quoteId))
    : [];
  const invoices = await invoicesOfConfirmation(confirmationId, exists.quoteId);
  const doc = confirmation.document;
  return {
    cancelled,
    // Texte und Leistungszeitraum für eine Auftragsverwaltung, die daraus Kommission und Liefertermin liest
    texts: {
      intro: doc.intro ?? "",
      note: doc.note ?? "",
      ...referencesOfDocument(doc.references),
      serviceFrom: doc.serviceFrom ?? null,
      serviceTo: doc.serviceTo ?? null,
    },
    lines: order.map((line) => ({
      position: line.position,
      quotePosition: line.quotePosition ?? null,
      description: line.description,
      itemNumber: line.itemNumber ?? "",
      unit: line.unit,
      net: line.net,
      confirmed: line.quantity,
      delivered: line.delivered,
      inDrafts: inDrafts.get(line.position) ?? 0,
      open: deliveryRemainder(line.effective, line.delivered),
      invoiced: invoiced.final.get(line.position) ?? 0,
      invoicedInDrafts: invoiced.drafts.get(line.position) ?? 0,
    })),
    quote: quote ? { id: quote.id, number: quote.number } : null,
    invoices,
    deliveryNotes: notes.map((n) => ({ id: n.id, number: n.number, status: n.status })),
  };
}
