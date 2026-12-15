import { invoicePosting, legacyCorrectionPosting, type InvoiceTotals, type Kontenrahmen } from "@haben/core";
import { eq } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";
import { advanceInvoicePosting } from "./advance-invoice.ts";
import { invoicePostingMode, invoiceVatDate } from "./invoice-tax.ts";
import type { Invoice } from "./invoices.ts";

/** Derselbe lesende Buchungsplan für Festschreibung und den Übergang alter EÜR-Ketten, ohne zweite Kontierungsformel. */
export async function invoiceBookings(tx: Db | Tx, invoice: Invoice, totals: InvoiceTotals, frame: Kontenrahmen, assetDisposal = false, corrects?: Invoice) {
  const versteuerung = await invoicePostingMode(invoice, tx);
  const bookings =
    invoice.advanceAccounting === "deferred"
      ? await advanceInvoicePosting(invoice, totals, frame, tx, assetDisposal)
      : [
          {
            date: await invoiceVatDate(invoice, tx),
            // Übernommene Erlöse stehen in den alten Büchern; auch spätere Korrektur-Stornos folgen deren Ursprung.
            lines: (await correctsLegacyInvoice(tx, corrects))
              ? legacyCorrectionPosting(totals, frame, versteuerung)
              : invoicePosting(totals, frame, versteuerung, invoice.taxTreatment, assetDisposal),
          },
        ];
  return bookings;
}

/** Korrigiert die Rechnung (über Korrekturen hinweg) eine aus Lexoffice übernommene? Dann gehören ihre Erlöse zu den alten Büchern */
async function correctsLegacyInvoice(q: Db | Tx, corrects: Invoice | undefined): Promise<boolean> {
  // let: Cursor folgt der Korrekturkette bis zur ursprünglichen übernommenen Rechnung.
  let current = corrects;
  // let: Tiefenzähler begrenzt den Cursor auch bei einer fehlerhaften Kette.
  for (let depth = 0; current && depth < 20; depth++) {
    if (current.lexofficeVoucherId) return true;
    if (!current.correctsId) return false;
    [current] = await q.select().from(schema.invoices).where(eq(schema.invoices.id, current.correctsId));
  }
  return false;
}
