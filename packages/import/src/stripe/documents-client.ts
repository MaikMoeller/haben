import {
  STRIPE_DOCUMENTS_API_VERSION,
  stripeCreditNoteSchema,
  stripeInvoiceLineSchema,
  stripeInvoiceSchema,
  stripeTaxRateSchema,
  type StripeCreditNote,
  type StripeInvoice,
  type StripeTaxRate,
} from "./documents-schema.ts";
import { StripeApiError, stripeHttp, type StripeClientOptions } from "./http.ts";

/*
 * Lesender Abruf der Rechnungen, Gutschriften, Steuersätze und PDFs, die Stripe Billing ausgestellt hat (#2092). Der Schlüssel
 * braucht Lesezugriff auf Rechnungen, Gutschriften und Steuersätze. Stripe erlaubt 25 Abrufe je Sekunde und Endpunkt
 * (https://docs.stripe.com/rate-limits); der Client bleibt mit 20 darunter.
 */

const MIN_INTERVAL_MS = 50;
/** Wie beim Hochladen einer Ausgangsrechnung */
const MAX_PDF_BYTES = 20 * 1024 * 1024;

/** Zeitraum in Unix-Sekunden, `lt` ausgeschlossen */
export interface StripeCreated {
  gte: number;
  lt: number;
}

export interface StripeDocumentsClient {
  /** Alle Rechnungen, die im Zeitraum angelegt wurden, auch Entwürfe, je mit allen Positionen */
  invoices(created: StripeCreated): Promise<StripeInvoice[]>;
  /** Alle Gutschriften, die im Zeitraum angelegt wurden */
  creditNotes(created: StripeCreated): Promise<StripeCreditNote[]>;
  /** Steuersätze des Kontos nach ihrer ID, auch deaktivierte */
  taxRates(): Promise<ReadonlyMap<string, StripeTaxRate>>;
  /** Das PDF unter der Adresse am Beleg (`invoice_pdf`, `pdf`). Stripe erzeugt es bei jedem Abruf neu, die Bytes unterscheiden sich */
  pdf(url: string): Promise<Uint8Array>;
}

export function stripeDocumentsClient(options: StripeClientOptions): StripeDocumentsClient {
  const http = stripeHttp(options, { apiVersion: STRIPE_DOCUMENTS_API_VERSION, minIntervalMs: MIN_INTERVAL_MS });
  const createdQuery = ({ gte, lt }: StripeCreated) => new URLSearchParams({ "created[gte]": String(gte), "created[lt]": String(lt) });

  async function withAllLines(invoice: StripeInvoice): Promise<StripeInvoice> {
    if (!invoice.lines.has_more) return invoice;
    const data = await http.list(`/v1/invoices/${encodeURIComponent(invoice.id)}/lines`, new URLSearchParams(), stripeInvoiceLineSchema);
    return { ...invoice, lines: { ...invoice.lines, data, has_more: false } };
  }

  return {
    invoices: async (created) => {
      const complete: StripeInvoice[] = [];
      // Nacheinander: Nach einem Fehler startet kein weiterer Abruf
      for (const invoice of await http.list("/v1/invoices", createdQuery(created), stripeInvoiceSchema)) complete.push(await withAllLines(invoice));
      return complete;
    },
    creditNotes: (created) => http.list("/v1/credit_notes", createdQuery(created), stripeCreditNoteSchema),
    taxRates: async () => new Map((await http.list("/v1/tax_rates", new URLSearchParams(), stripeTaxRateSchema)).map((rate) => [rate.id, rate])),
    pdf: async (url) => {
      const bytes = await http.file(url, MAX_PDF_BYTES);
      if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
        throw new StripeApiError("Stripe hat statt des PDFs etwas anderes geliefert.", 200, "Datei");
      }
      return bytes;
    },
  };
}
