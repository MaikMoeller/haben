import { asc, and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { onValidInvoice } from "../rechnungen/index.ts";
import { documentCancelled, rechargeableCost } from "./aufwand.ts";

/* Weiterberechnungen lesen (#1519): am Beleg, offen je Kunde und an der Rechnung. */

const r = schema.documentRecharges;

/** Die Weiterberechnung steht auf einer Rechnung, die gilt; nach deren Storno ist sie wieder offen */
export const onActiveInvoice = onValidInvoice(r.invoiceId);

/** Angelegt und noch nicht abgerechnet. Mit dem Storno des Belegs entfällt, was offen ist, auch wenn es erst danach wieder offen wird */
export const isOpen = sql<boolean>`(not ${onActiveInvoice} and not ${documentCancelled(r.documentId)})`;

const columns = {
  id: r.id,
  documentId: r.documentId,
  contactId: r.contactId,
  contactName: schema.contacts.name,
  description: r.description,
  quantity: r.quantity,
  unit: r.unit,
  costCents: r.costCents,
  unitPriceCents: r.unitPriceCents,
  /** Rechnung, auf der sie steht (Entwurf oder festgeschrieben); null = auf keiner, auch nach dem Storno der Rechnung */
  invoiceId: sql<string | null>`case when ${onActiveInvoice} then ${r.invoiceId} end`,
  invoiceNumber: sql<string | null>`case when ${onActiveInvoice} then ${schema.invoices.number} end`,
  invoiceStatus: sql<"draft" | "final" | null>`case when ${onActiveInvoice} then ${schema.invoices.status} end`,
  /** Der Beleg dahinter, nur für dich */
  supplierName: schema.documents.supplierName,
  documentDate: schema.documents.documentDate,
  documentNumber: schema.documents.invoiceNumber,
};

export const selectRecharges = (q: Pick<typeof db, "select"> = db) =>
  q
    .select(columns)
    .from(r)
    .innerJoin(schema.contacts, eq(schema.contacts.id, r.contactId))
    .innerJoin(schema.documents, eq(schema.documents.id, r.documentId))
    .leftJoin(schema.invoices, eq(schema.invoices.id, r.invoiceId))
    .orderBy(asc(r.createdAt), asc(r.id))
    .$dynamic();

export type Recharge = Awaited<ReturnType<typeof selectRecharges>>[number];

export interface DocumentRecharges {
  /** Aufwand, den der Beleg gebucht hat; null = hier lässt sich nichts weiterberechnen */
  cost: number | null;
  recharges: Recharge[];
  /** Ist der Beleg neu erfasst: was aus seinen stornierten Vorgängern schon auf einer Rechnung steht */
  fromReplaced: Recharge[];
}

/** Die stornierten Belege, die dieser ersetzt, auch über mehrere Neuerfassungen */
const replacedDocuments = (documentId: string) => sql`(with recursive replaced(id) as (
    select replaces_document_id from documents where id = ${documentId}
    union select d.replaces_document_id from documents d join replaced on d.id = replaced.id
  ) select id from replaced)`;

/** Weiterberechnungen eines Belegs */
export async function rechargesOfDocument(documentId: string): Promise<DocumentRecharges> {
  return {
    cost: await rechargeableCost(db, documentId),
    recharges: await selectRecharges().where(eq(r.documentId, documentId)),
    fromReplaced: await selectRecharges().where(and(sql`${r.documentId} in ${replacedDocuments(documentId)}`, onActiveInvoice)),
  };
}

/** Offene Weiterberechnungen eines Kunden, aus allen Belegen */
export const openRechargesOfContact = (contactId: string): Promise<Recharge[]> => selectRecharges().where(and(eq(r.contactId, contactId), isOpen));

/** Die Weiterberechnungen, die eine Rechnung enthält. Nach ihrem Storno keine: Sie sind dann wieder änderbar, auch der Kunde */
export const rechargesOfInvoice = (invoiceId: string): Promise<Recharge[]> => selectRecharges().where(and(eq(r.invoiceId, invoiceId), onActiveInvoice));

/** Belege mit offenen Weiterberechnungen, für den Filter der Belegliste */
export async function documentsWithOpenRecharges(): Promise<Set<string>> {
  const rows = await db.selectDistinct({ documentId: r.documentId }).from(r).where(isOpen);
  return new Set(rows.map((row) => row.documentId));
}
