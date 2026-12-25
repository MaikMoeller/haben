import { discountFromColumns, formatExchangeRate, istTabellenkurs } from "@haben/core";
import { isNotNull } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { isUniqueViolation } from "../../errors.ts";
import { deductionIds, type DeductionOptions } from "./advance-deductions.ts";
import type { DraftInput } from "./draft-schema.ts";
import { activeInvoiceByReference } from "./external-sequence.ts";
import { assertCustomer, insertDraft, lineInputOf } from "./invoice-drafts.ts";
import type { Invoice, InvoiceLine } from "./invoices.ts";

/*
 * Externe Referenz eines Rechnungsentwurfs (#199): Plattform und Bestellnummer eines Vorgangs außerhalb von Haben, etwa
 * einer Etsy-Bestellung, aus der ein eigenes Werkzeug über die REST-API einen Entwurf anlegt. Dieselbe Referenz legt
 * keinen zweiten Entwurf an, sondern liefert den vorhandenen; so darf ein Workflow eine Bestellung gefahrlos erneut
 * schicken. Der eindeutige Index invoices_external_ref sichert das auch bei gleichzeitigen Anfragen. Ist die Rechnung
 * storniert, entsteht mit derselben Referenz eine neue (external-sequence.ts).
 */

/**
 * Quelle der Entwürfe, die ein KI-Assistent über MCP anlegt (#3885). Der führende Unterstrich ist in der REST-API unzulässig
 * (externalReferenceSchema): Ein Programm gäbe seinen Entwurf sonst als den eines Assistenten aus, und dieser dürfte ihn ändern.
 */
export const KI_ASSISTENT_QUELLE = "_haben-ki-assistent";

export const externalReferenceSchema = z.object({
  /** Plattform in Kleinbuchstaben, z. B. etsy, ebay, shopify */
  externalSource: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9._-]*$/, "Plattform in Kleinbuchstaben, Ziffern, Punkt, Bindestrich oder Unterstrich, z. B. etsy"),
  /** Bestell- oder Vorgangsnummer auf der Plattform */
  externalId: z
    .string()
    .trim()
    .min(1, "Bestellnummer fehlt")
    .max(100)
    .regex(/^[^\p{Cc}]+$/u, "Bestellnummer ohne Steuerzeichen"),
});

export type ExternalReference = z.infer<typeof externalReferenceSchema>;

/**
 * Alle Quellen, aus denen schon Rechnungen oder Lieferscheine kommen, für die Wahl bei den Rechten je Quelle (#1918, #3646).
 * Die Entwürfe des KI-Assistenten fehlen: Kein Token schreibt sie fest oder mahnt sie, das bleibt ein Klick in Haben.
 */
export async function externalDocumentSources(): Promise<string[]> {
  const rows = await Promise.all(
    [schema.invoices, schema.deliveryNoteDrafts, schema.deliveryNotes].map((table) =>
      db.selectDistinct({ source: table.externalSource }).from(table).where(isNotNull(table.externalSource)),
    ),
  );
  return [...new Set(rows.flat().flatMap((row) => (row.source && row.source !== KI_ASSISTENT_QUELLE ? [row.source] : [])))].sort();
}

/**
 * Legt einen Entwurf mit externer Referenz an, oder liefert die Rechnung, die für diese Referenz gilt (Entwurf oder
 * festgeschrieben und nicht storniert, unverändert). `created` sagt, welcher Fall eingetreten ist.
 */
export async function createDraftForReference(
  actor: string,
  input: DraftInput,
  reference: ExternalReference,
  /** false = der Kontakt kommt aus den Einstellungen (Store-Gesellschaft), nicht aus einer Eingabe; dort gilt, was gespeichert ist */
  { checkContact = true, checkDeductions }: { checkContact?: boolean } & DeductionOptions = {},
): Promise<{ invoice: Invoice; created: boolean }> {
  const existing = await activeInvoiceByReference(reference);
  if (existing) return { invoice: existing, created: false };
  try {
    const invoice = await withActor(actor, async (tx) => {
      if (checkContact) await assertCustomer(tx, input.contactId);
      return insertDraft(tx, input, reference, { checkDeductions });
    });
    return { invoice, created: true };
  } catch (error) {
    // Gleichzeitig angelegt: die andere Anfrage hat gewonnen, ihr Entwurf gilt
    if (!isUniqueViolation(error, "invoices_external_ref")) throw error;
    const winner = await activeInvoiceByReference(reference);
    if (!winner) throw error;
    return { invoice: winner, created: false };
  }
}

/**
 * Eingabe des Editors aus einem gespeicherten Entwurf, wie die Seite /rechnungen/$id sie aufbaut: eigene Positionen ohne
 * die Abzüge einer Schlussrechnung, ein übernommener USt-Kurs bleibt leer und folgt dem Leistungsmonat.
 */
export function draftInputOf(invoice: Invoice, lines: InvoiceLine[]): DraftInput {
  return {
    contactId: invoice.contactId,
    defaultKost1Id: invoice.defaultKost1Id,
    defaultKost2Id: invoice.defaultKost2Id,
    contactPersonId: invoice.contactPersonId,
    bankverbindungId: invoice.bankverbindungId,
    letterheadProfileId: invoice.letterheadProfileId,
    issueDate: invoice.issueDate,
    serviceFrom: invoice.serviceFrom,
    serviceTo: invoice.serviceTo,
    paymentTermDays: invoice.paymentTermDays,
    paymentMethod: invoice.paymentMethod,
    sepaMandateId: invoice.sepaMandateId,
    paidVia: invoice.paidVia,
    paidOn: invoice.paidOn,
    skonto: invoice.skonto,
    format: invoice.format,
    intro: invoice.intro,
    note: invoice.note,
    propertyRetention: invoice.propertyRetention,
    groupedNumbering: invoice.groupedNumbering,
    attachmentsInEInvoice: invoice.attachmentsInEInvoice,
    deliveryAddress: invoice.deliveryAddress,
    buyerOrderReference: invoice.buyerOrderReference,
    sellerOrderReference: invoice.sellerOrderReference,
    despatchAdviceReference: invoice.despatchAdviceReference,
    taxTreatment: invoice.taxTreatment,
    exemptionReason: invoice.exemptionReason,
    taxDetails: invoice.taxDetails,
    priceMode: invoice.priceMode,
    language: invoice.language,
    variant: invoice.variant,
    advanceType: invoice.advanceType,
    replacesInvoiceId: invoice.replacesInvoiceId,
    quoteId: invoice.quoteId,
    deducts: deductionIds(lines),
    currency: invoice.currency,
    exchangeRate: invoice.exchangeRate && !istTabellenkurs(invoice.exchangeRateSource) ? formatExchangeRate(invoice.exchangeRate) : null,
    exchangeRateDate: istTabellenkurs(invoice.exchangeRateSource) ? null : invoice.exchangeRateDate,
    // Rabatte bleiben, wenn die API nur andere Felder ändert; Positionsrabatte setzt sie nicht
    discount: discountFromColumns(invoice.discountPercent, invoice.discountAmount),
    lines: lines.filter((line) => !line.deductionOf).map(lineInputOf),
  };
}
