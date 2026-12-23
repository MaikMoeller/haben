import { z } from "zod";

/*
 * Rechnung, Gutschrift und Steuersatz, wie Stripe sie in der festen API-Version liefert, nur mit den Feldern, die Haben liest:
 * https://docs.stripe.com/api/invoices/object, https://docs.stripe.com/api/invoice-line-item/object,
 * https://docs.stripe.com/api/credit_notes/object, https://docs.stripe.com/api/tax_rates/object
 */

/**
 * Seit dieser Version steht die Steuer je Satz in `total_taxes`
 * (https://docs.stripe.com/changelog/basil/2025-03-31/invoice-tax-configurations); ohne feste Version gälte die des Kontos.
 */
export const STRIPE_DOCUMENTS_API_VERSION = "2025-03-31.basil";

/** Verweis auf ein anderes Objekt: seine ID oder, aufgeklappt, das Objekt */
const reference = z.union([z.string(), z.looseObject({ id: z.string() })]).transform((value) => (typeof value === "string" ? value : value.id));
const unixSeconds = z.number().int();
/** In der kleinsten Einheit der Währung, wie Stripe sie führt (https://docs.stripe.com/currencies) */
const amount = z.number().int();

const totalTaxSchema = z.looseObject({
  amount,
  taxable_amount: amount.nullish(),
  tax_rate_details: z.looseObject({ tax_rate: reference }).nullish(),
});

export const stripeInvoiceLineSchema = z.looseObject({
  id: z.string(),
  amount,
  period: z.looseObject({ start: unixSeconds, end: unixSeconds }),
  /** `invoice_item_details` haben nur Einzelposten; `subscription` nennt das Abo, zu dem einer gehört */
  parent: z.looseObject({ invoice_item_details: z.looseObject({ proration: z.boolean().nullish(), subscription: reference.nullish() }).nullish() }).nullish(),
});
export type StripeInvoiceLine = z.infer<typeof stripeInvoiceLineSchema>;

export const stripeInvoiceSchema = z.looseObject({
  id: z.string(),
  number: z.string().nullish(),
  effective_at: unixSeconds.nullish(),
  due_date: unixSeconds.nullish(),
  status_transitions: z.looseObject({ finalized_at: unixSeconds.nullish(), voided_at: unixSeconds.nullish() }),
  currency: z.string(),
  total: amount,
  total_excluding_tax: amount.nullish(),
  total_taxes: z.array(totalTaxSchema).nullish(),
  /** Stripe Tax: Stripe bestimmt Leistungsort und Steuer selbst */
  automatic_tax: z.looseObject({ enabled: z.boolean() }).nullish(),
  /** Stripe Connect: `self` oder das Konto, in dessen Namen die Rechnung ausgestellt ist */
  issuer: z.looseObject({ type: z.string() }).nullish(),
  on_behalf_of: reference.nullish(),
  /** Versandkosten und Lieferanschrift stehen nur an Rechnungen mit Versand */
  shipping_cost: z.looseObject({}).nullish(),
  shipping_details: z.looseObject({}).nullish(),
  customer: reference.nullish(),
  customer_name: z.string().nullish(),
  customer_email: z.string().nullish(),
  customer_address: z
    .looseObject({
      line1: z.string().nullish(),
      line2: z.string().nullish(),
      postal_code: z.string().nullish(),
      city: z.string().nullish(),
      country: z.string().nullish(),
    })
    .nullish(),
  customer_tax_ids: z.array(z.looseObject({ type: z.string(), value: z.string().nullish() })).nullish(),
  /** Die Liste der Rechnungen liefert je Rechnung nur die ersten Positionen */
  lines: z.looseObject({ data: z.array(stripeInvoiceLineSchema), has_more: z.boolean() }),
  invoice_pdf: z.string().nullish(),
});
export type StripeInvoice = z.infer<typeof stripeInvoiceSchema>;

export const stripeCreditNoteSchema = z.looseObject({
  id: z.string(),
  number: z.string(),
  invoice: reference,
  created: unixSeconds,
  effective_at: unixSeconds.nullish(),
  voided_at: unixSeconds.nullish(),
  currency: z.string(),
  total: amount,
  total_excluding_tax: amount.nullish(),
  total_taxes: z.array(totalTaxSchema).nullish(),
  pdf: z.string().nullish(),
});
export type StripeCreditNote = z.infer<typeof stripeCreditNoteSchema>;

export const stripeTaxRateSchema = z.looseObject({
  id: z.string(),
  percentage: z.number(),
  country: z.string().nullish(),
  /** Freitext, bei älteren Sätzen oft die einzige Angabe zum Land */
  jurisdiction: z.string().nullish(),
  state: z.string().nullish(),
  tax_type: z.string().nullish(),
});
export type StripeTaxRate = z.infer<typeof stripeTaxRateSchema>;
