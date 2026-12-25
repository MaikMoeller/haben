import { DEFAULT_DELIVERY_NOTE_NUMBER_FORMAT, DEFAULT_ORDER_CONFIRMATION_NUMBER_FORMAT } from "@haben/core";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema, type Tx } from "../../db/index.ts";
import { geprueft } from "../../errors.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";
import { attachmentFileProblem, storeAttachmentFile, type AttachmentFile } from "./attachment-store.ts";
import { putNumberFormats } from "./number-formats.ts";
import { QuoteError } from "./quote-error.ts";

/*
 * Nummernformate und Standardanhänge aus der Einstellungsdatei einer anderen Instanz (#488) in der Transaktion des
 * Aufrufers. Zählerstände der Nummernkreise kommen nicht mit: Die neue Instanz beginnt bei 1, wer anders
 * beginnen will, stellt die nächste Nummer ein. Die Anhänge kommen als Bytes, deren SHA-256 modules/instanzwechsel schon
 * geprüft hat.
 */

const formateSchema = z.object({
  invoiceNumberFormat: z.string().max(100),
  quoteNumberFormat: z.string().max(100),
  invoiceCounterRunning: z.boolean(),
  invoiceCounterMonthly: z.boolean().optional(),
  quoteCounterRunning: z.boolean(),
  quoteCounterMonthly: z.boolean().optional(),
  // Ab Version 18 (#2479); eine ältere Datei hat keines, dann bleibt das gespeicherte
  deliveryNoteNumberFormat: z.string().max(100).optional(),
  // Ab Version 31 (#3610); eine ältere Datei hat sie nicht, dann bleibt das Gespeicherte
  orderConfirmationNumberFormat: z.string().max(100).optional(),
  orderConfirmationCounterRunning: z.boolean().optional(),
  orderConfirmationCounterMonthly: z.boolean().optional(),
  deliveryNoteCounterRunning: z.boolean().optional(),
  deliveryNoteCounterMonthly: z.boolean().optional(),
});

export async function nummernformateUebernehmen(tx: Tx, company: unknown): Promise<void> {
  const formate = geprueft(formateSchema, company, "Nummernformate");
  const [current] = await tx
    .select({
      invoiceNumberFormat: schema.company.invoiceNumberFormat,
      quoteNumberFormat: schema.company.quoteNumberFormat,
      invoiceCounterRunning: schema.company.invoiceCounterRunning,
      invoiceCounterMonthly: schema.company.invoiceCounterMonthly,
      quoteCounterRunning: schema.company.quoteCounterRunning,
      quoteCounterMonthly: schema.company.quoteCounterMonthly,
      invoiceCounterPerCustomer: schema.company.invoiceCounterPerCustomer,
      quoteCounterPerCustomer: schema.company.quoteCounterPerCustomer,
      orderConfirmationNumberFormat: schema.company.orderConfirmationNumberFormat,
      orderConfirmationCounterRunning: schema.company.orderConfirmationCounterRunning,
      orderConfirmationCounterMonthly: schema.company.orderConfirmationCounterMonthly,
      deliveryNoteNumberFormat: schema.company.deliveryNoteNumberFormat,
      deliveryNoteCounterRunning: schema.company.deliveryNoteCounterRunning,
      deliveryNoteCounterMonthly: schema.company.deliveryNoteCounterMonthly,
    })
    .from(schema.company)
    .where(eq(schema.company.id, 1));
  // Fremdprogramme kennen keine Kundenkreise: die Einstellung bleibt, wie sie ist (#1426)
  await putNumberFormats(
    tx,
    {
      invoice: formate.invoiceNumberFormat,
      quote: formate.quoteNumberFormat,
      invoiceRunning: formate.invoiceCounterRunning,
      invoiceMonthly: formate.invoiceCounterMonthly ?? false,
      quoteRunning: formate.quoteCounterRunning,
      quoteMonthly: formate.quoteCounterMonthly ?? false,
      deliveryNote: formate.deliveryNoteNumberFormat,
      deliveryNoteRunning: formate.deliveryNoteCounterRunning,
      deliveryNoteMonthly: formate.deliveryNoteCounterMonthly ?? false,
      orderConfirmation: formate.orderConfirmationNumberFormat,
      orderConfirmationRunning: formate.orderConfirmationCounterRunning,
      orderConfirmationMonthly: formate.orderConfirmationCounterMonthly ?? false,
    },
    current ?? {
      invoiceNumberFormat: "",
      quoteNumberFormat: "",
      invoiceCounterRunning: false,
      invoiceCounterMonthly: false,
      quoteCounterRunning: false,
      quoteCounterMonthly: false,
      invoiceCounterPerCustomer: false,
      quoteCounterPerCustomer: false,
      orderConfirmationNumberFormat: DEFAULT_ORDER_CONFIRMATION_NUMBER_FORMAT,
      orderConfirmationCounterRunning: false,
      orderConfirmationCounterMonthly: false,
      deliveryNoteNumberFormat: DEFAULT_DELIVERY_NOTE_NUMBER_FORMAT,
      deliveryNoteCounterRunning: false,
      deliveryNoteCounterMonthly: false,
    },
  );
}

export async function standardanhaengeUebernehmen(tx: Tx, files: readonly AttachmentFile[]): Promise<void> {
  if (files.length > MAX_INVOICE_ATTACHMENTS) throw new QuoteError(`Höchstens ${MAX_INVOICE_ATTACHMENTS} Standardanhänge.`);
  for (const file of files) {
    const problem = attachmentFileProblem(file);
    if (problem) throw new QuoteError(`Standardanhang ${problem}`);
    const stored = await storeAttachmentFile(tx, file);
    // Dieselbe Datei zweimal in der Datei ergibt einen Anhang, wie beim Hinzufügen in den Einstellungen
    await tx
      .insert(schema.quoteDefaultAttachments)
      .values({ ...stored, mimeType: "application/pdf" })
      .onConflictDoNothing({ target: schema.quoteDefaultAttachments.sha256 });
  }
}
