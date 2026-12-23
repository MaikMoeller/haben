import {
  addDays,
  germanDay,
  inEuVatArea,
  kundenUstIdSperre,
  LAENDER,
  normalizeUstId,
  TAX_RATES,
  vatTerritory,
  type Cents,
  type TaxTreatment,
} from "@haben/core";
import { parseImportCountry } from "../csv-import/values.ts";
import type { StripeCreditNote, StripeInvoice, StripeInvoiceLine, StripeTaxRate } from "./documents-schema.ts";

/*
 * Rechnungen und Gutschriften aus Stripe Billing für die Übernahme als Ausgangsrechnung aus einem Fremdsystem (#2092, #660):
 * Stripe hat sie ausgestellt und verschickt, Haben übernimmt Nummer, Datum, PDF und Steuer je Satz unverändert. Hier steht,
 * was ohne Datenbank geht: Steuer je Satz, Steuerbehandlung, Leistungszeitraum und Käufer. Was sich nicht eindeutig
 * einordnen lässt, trägt den Grund, statt dass Haben rät.
 *
 * Die Steuer je Satz kommt aus `total_taxes`, dem Ausweis der ganzen Rechnung nach Rabatt; die Summe der gerundeten
 * Positionen kann davon abweichen.
 *
 * Eine Rechnung ohne Steuer behandelt Haben als sonstige Leistung mit Leistungsort beim Kunden, wie bei Abos für Software:
 * für Unternehmen § 3a Abs. 2 UStG, für Privatkunden im Drittland § 3a Abs. 4 und 5 UStG. Im EU-Ausland schuldet das
 * Unternehmen die Steuer (Art. 196 MwStSystRL, § 14a Abs. 1 UStG).
 */

/** Netto und Steuer eines Satzes in der kleinsten Einheit der Belegwährung; Gutschriften positiv, wie Stripe sie führt */
export interface StripeTaxLine {
  /** Basispunkte */
  rate: (typeof TAX_RATES)[number];
  net: Cents;
  tax: Cents;
}

export type StripeTaxTreatment = Extract<TaxTreatment, "regulaer" | "reverse_charge" | "drittland">;

/** Käufer, wie er auf der Rechnung steht: Stripe hält ihn beim Finalisieren fest. Felder wie an einem Kontakt */
export interface StripeBuyer {
  /** `cus_…` */
  customerId: string;
  name: string;
  email: string;
  strasse: string;
  plz: string;
  ort: string;
  land: string;
  /** Nur eine USt-IdNr. aus der EU, in der Schreibweise von normalizeUstId; leer = keine */
  ustId: string;
}

interface StripeDocumentHead {
  stripeId: string;
  number: string;
  /** Datum auf dem Beleg, in deutscher Zeit */
  issueDate: string;
  /** ISO 4217 */
  currency: string;
  /** Tag, an dem Stripe den Beleg storniert hat, in deutscher Zeit; sonst null */
  voidedOn: string | null;
}

export interface StripeInvoiceDocument extends StripeDocumentHead {
  /** Bei automatischem Einzug nennt Stripe keine Fälligkeit; dann der Rechnungstag */
  dueDate: string;
  /**
   * Leistungszeitraum; null, wenn Stripe keinen nennt. Bei einem Abo im Voraus endet er nach dem Rechnungsdatum: Die Steuer
   * entsteht dann schon mit der Zahlung (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG).
   */
  serviceFrom: string | null;
  serviceTo: string | null;
  taxes: StripeTaxLine[];
  taxTreatment: StripeTaxTreatment;
  buyer: StripeBuyer;
  pdfUrl: string;
}

export interface StripeCreditNoteDocument extends StripeDocumentHead {
  /** Rechnung (`in_…`), die die Gutschrift mindert */
  invoiceId: string;
  taxes: StripeTaxLine[];
  pdfUrl: string;
}

/** Ohne Betrag (nichts zu übernehmen) oder mit dem Grund, warum Haben den Beleg nicht selbst einordnet */
type StripeNotClassified = StripeDocumentHead & ({ kind: "zero" } | { kind: "unclear"; reason: string });

export type StripeClassified<T extends StripeDocumentHead> = { kind: "document"; document: T } | StripeNotClassified;

const COUNTRIES = new Set<string>(LAENDER);
const DAY_SECONDS = 86_400;

const dayOf = (unixSeconds: number) => germanDay(new Date(unixSeconds * 1000));
const utcDayOf = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 10);
/** Datumsangaben JJJJ-MM-TT ordnen sich als Text */
const latestDay = (days: string[]) => days.toSorted().at(-1)!;
const upper = (value: string | null | undefined) => value?.trim().toUpperCase() ?? "";
/** Ländercode, auch aus dem Text älterer Kunden und Steuersätze („Germany“); unbekannter Text bleibt stehen */
function countryCode(value: string | null | undefined): string {
  const text = upper(value);
  const parsed = parseImportCountry(text);
  return text && parsed.ok ? parsed.value : text;
}
const isTaxRate = (rate: number): rate is StripeTaxLine["rate"] => (TAX_RATES as readonly number[]).includes(rate);

/**
 * Warum ein Steuersatz keine deutsche Umsatzsteuer ist, sonst null. Ältere Sätze nennen oft weder Land noch Art; dann gilt er
 * als deutsch. Nennt er nur die Art („vat“), fehlt das Land.
 */
function foreignTaxReason(rate: StripeTaxRate): string | null {
  const country = countryCode(rate.country) || countryCode(rate.jurisdiction);
  if (upper(rate.state) || (rate.tax_type && rate.tax_type !== "vat")) return "Steuersatz einer anderen Steuerart oder Region: keine deutsche Umsatzsteuer";
  if (country) return country === "DE" ? null : `Steuersatz für „${country}“: keine deutsche Umsatzsteuer`;
  return rate.tax_type ? "Steuersatz ohne Land bei Stripe" : null;
}

/**
 * Haben rechnet in Hundertsteln. Diese Währungen nennt Stripe in ganzen Einheiten (500 JPY als 500) oder in Tausendsteln
 * (5,000 KWD als 5000): https://docs.stripe.com/currencies#zero-decimal und die Nachkommastellen nach ISO 4217. UGX führt
 * Stripe dort und zugleich als Sonderfall mit zwei Stellen, deshalb bleibt es vorsichtshalber gesperrt.
 */
const NON_TWO_DECIMAL = new Set([
  ...["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"],
  ...["BHD", "JOD", "KWD", "OMR", "TND"],
]);
const currencyProblem = (currency: string) =>
  NON_TWO_DECIMAL.has(currency) ? `Betrag in ${currency}: Haben kennt nur Währungen mit zwei Nachkommastellen` : null;

type Totals = Pick<StripeInvoice, "total" | "total_excluding_tax" | "total_taxes">;

/** Steuersatz einer Zeile des Steuerausweises oder der Grund, warum Haben ihn nicht übernimmt */
function rateOf(tax: NonNullable<Totals["total_taxes"]>[number], taxRates: ReadonlyMap<string, StripeTaxRate>): StripeTaxLine["rate"] | string {
  // Kein Steuerausweis, auch wenn ein Satz dabeisteht: „Reverse Charge“ zu 0 % oder ein Kunde mit `tax_exempt`
  if (tax.amount === 0) return 0;
  const taxRate = taxRates.get(tax.tax_rate_details?.tax_rate ?? "");
  if (!taxRate) return "Steuersatz bei Stripe nicht gefunden";
  const foreign = foreignTaxReason(taxRate);
  if (foreign) return foreign;
  const rate = taxRate.percentage * 100;
  return isTaxRate(rate) ? rate : `Steuersatz ${taxRate.percentage.toLocaleString("de-DE")} %: Haben kennt für Rechnungen nur 19 %, 7 % und 0 %`;
}

/**
 * Netto und Steuer je Satz, höchster Satz zuerst, oder der Grund, warum es nicht geht. Was keinem Satz unterliegt, steht unter
 * 0 %. Netto und Steuer ergeben zusammen immer genau den Betrag des Belegs.
 */
export function stripeTaxLines(totals: Totals, taxRates: ReadonlyMap<string, StripeTaxRate>): StripeTaxLine[] | string {
  const taxes = (totals.total_taxes ?? []).map((tax) => ({ rate: rateOf(tax, taxRates), net: tax.taxable_amount ?? 0, tax: tax.amount }));
  const problem = taxes.map((tax) => tax.rate).find((rate) => typeof rate === "string");
  if (problem !== undefined) return problem;
  // Bei Gutschriften darf `taxable_amount` fehlen; als 0 gelesen stünde das Netto unter 0 % statt bei seinem Satz
  if ((totals.total_taxes ?? []).some((tax) => tax.amount !== 0 && tax.taxable_amount == null))
    return "Stripe nennt zur Steuer keinen steuerpflichtigen Betrag";
  const taxTotal = taxes.reduce((sum, tax) => sum + tax.tax, 0);
  const net = totals.total_excluding_tax ?? totals.total - taxTotal;
  const untaxed = net - taxes.reduce((sum, tax) => sum + tax.net, 0);
  if (untaxed < 0 || net + taxTotal !== totals.total) return "Der Steuerausweis passt nicht zum Betrag des Belegs";
  const parts = [...taxes, { rate: 0, net: untaxed, tax: 0 }];
  const lines = TAX_RATES.map((rate) => {
    const same = parts.filter((part) => part.rate === rate);
    return { rate, net: same.reduce((sum, part) => sum + part.net, 0), tax: same.reduce((sum, part) => sum + part.tax, 0) };
  }).filter((line) => line.net !== 0 || line.tax !== 0);
  const negative = lines.find((line) => line.net < 0 || line.tax < 0);
  return negative ? `Beleg mit negativem Betrag bei ${negative.rate / 100} %` : lines;
}

/** Verschiedene USt-IdNrn. aus der EU, die Stripe am Käufer nennt; ein Kunde kann mehrere hinterlegt haben */
const euVatIds = (invoice: StripeInvoice) => [
  ...new Set((invoice.customer_tax_ids ?? []).filter((id) => id.type === "eu_vat" && id.value).map((id) => normalizeUstId(id.value!))),
];

function buyerOf(invoice: StripeInvoice): StripeBuyer {
  const address = invoice.customer_address;
  return {
    customerId: invoice.customer ?? "",
    name: invoice.customer_name?.trim() || invoice.customer_email?.trim() || "",
    email: invoice.customer_email?.trim() ?? "",
    strasse: [address?.line1, address?.line2].flatMap((line) => line?.trim() || []).join(", "),
    plz: address?.postal_code?.trim() ?? "",
    ort: address?.city?.trim() ?? "",
    land: countryCode(address?.country),
    ustId: euVatIds(invoice)[0] ?? "",
  };
}

/** Warum der Käufer für eine Rechnung in Haben nicht reicht, sonst null. Sondergebiete zählen nicht zum Gebiet ihres Landes (§ 1 Abs. 2 und 2a UStG) */
function buyerProblem(buyer: StripeBuyer): string | null {
  if (!buyer.name) return "Kunde ohne Namen bei Stripe";
  if (!buyer.land) return "Land des Kunden fehlt bei Stripe";
  if (!COUNTRIES.has(buyer.land)) return `Land des Kunden bei Stripe ist kein Ländercode („${buyer.land}“)`;
  const territory = vatTerritory(buyer.land, buyer.plz);
  return territory ? `Kunde in einem umsatzsteuerlichen Sondergebiet (${territory})` : null;
}

/**
 * Mit deutscher Steuer regulär, auch bei einem Kunden im Ausland; nur nicht an ein Unternehmen im EU-Ausland mit USt-IdNr.:
 * Dessen Leistungsort läge dort, und zu Unrecht ausgewiesene Steuer schuldet der Aussteller nach § 14c Abs. 1 UStG. Ohne
 * Steuer im EU-Ausland mit USt-IdNr. Reverse Charge, außerhalb der EU nicht steuerbar im Inland.
 */
function treatmentOf(taxes: StripeTaxLine[], buyer: StripeBuyer): { treatment: StripeTaxTreatment } | { reason: string } {
  const otherEuCountry = buyer.land !== "DE" && inEuVatArea(buyer.land);
  if (taxes.some((line) => line.rate > 0)) {
    if (taxes.some((line) => line.rate === 0)) return { reason: "Positionen mit und ohne Umsatzsteuer auf einer Rechnung" };
    if (otherEuCountry && buyer.ustId)
      return { reason: "Deutsche Umsatzsteuer an ein Unternehmen im EU-Ausland mit USt-IdNr. (Reverse Charge oder § 14c UStG)" };
    return { treatment: "regulaer" };
  }
  if (buyer.land === "DE") return { reason: "Kunde in Deutschland, aber ohne Umsatzsteuer" };
  if (!otherEuCountry) return { treatment: "drittland" };
  if (!buyer.ustId) return { reason: "Kunde im EU-Ausland ohne USt-IdNr. und ohne Umsatzsteuer" };
  const problem = kundenUstIdSperre("reverse_charge", buyer.ustId);
  return problem ? { reason: problem } : { treatment: "reverse_charge" };
}

/**
 * Letzter Tag einer Position. Beim Abo ist `period.end` zugleich der Beginn des nächsten Zeitraums, der letzte Tag also der
 * davor, sonst zählte ein Kalendermonat zum Folgemonat. Das gilt auch für anteilige Beträge und Einmalposten eines Abos
 * (`add_invoice_items` übernehmen seinen Zeitraum) und für einen anderen Einzelposten über ganze Tage. Sonst zählt dessen Ende
 * mit („inclusive“), und zwar der Tag in UTC: Das Monatsende um 23:59:59 Uhr UTC ist in Deutschland schon der Erste. Ein
 * Zeitraum innerhalb eines Tages endet an diesem Tag.
 */
function lastDay({ period, parent }: StripeInvoiceLine): string {
  const item = parent?.invoice_item_details;
  const inclusive = item && !item.proration && !item.subscription && (period.end - period.start) % DAY_SECONDS !== 0;
  return latestDay([dayOf(period.start), inclusive ? utcDayOf(period.end - 1) : addDays(dayOf(period.end), -1)]);
}

/**
 * Leistungszeitraum vom ersten bis zum letzten Tag aller Positionen, die etwas kosten: Eine Minderung ist keine Leistung, etwa
 * die gutgeschriebene Restzeit des alten Tarifs. Null, wenn eine keinen Zeitraum nennt: Anfang gleich Ende ist nur der Zeitpunkt,
 * an dem sie angelegt wurde.
 */
export function servicePeriod(lines: StripeInvoiceLine[]): { from: string; to: string } | null {
  const billed = lines.filter((line) => line.amount > 0);
  if (billed.length === 0 || billed.some(({ period }) => period.start >= period.end)) return null;
  return { from: billed.map(({ period }) => dayOf(period.start)).toSorted()[0]!, to: latestDay(billed.map(lastDay)) };
}

const voidedDay = (voidedAt: number | null | undefined) => (voidedAt ? dayOf(voidedAt) : null);

/** Betrag 0 ohne Steuer ist nichts zu übernehmen; mit Steuer (100 € zu 19 % gegen eine Position ohne Steuer) fehlte sie sonst */
function classifyZero(head: StripeDocumentHead, totals: Totals): StripeNotClassified {
  if ((totals.total_taxes ?? []).every((tax) => tax.amount === 0)) return { ...head, kind: "zero" };
  return { ...head, kind: "unclear", reason: "Beleg über 0 € mit ausgewiesener Steuer" };
}

/** Rechnung einordnen; null für einen Entwurf */
export function classifyStripeInvoice(invoice: StripeInvoice, taxRates: ReadonlyMap<string, StripeTaxRate>): StripeClassified<StripeInvoiceDocument> | null {
  const { finalized_at: finalizedAt, voided_at: voidedAt } = invoice.status_transitions;
  if (!finalizedAt || !invoice.number) return null;
  const issueDate = dayOf(invoice.effective_at ?? finalizedAt);
  const head = { stripeId: invoice.id, number: invoice.number, issueDate, currency: upper(invoice.currency), voidedOn: voidedDay(voidedAt) };
  const unclear = (reason: string) => ({ ...head, kind: "unclear" as const, reason });
  if (invoice.total === 0) return classifyZero(head, invoice);
  if (invoice.total < 0) return unclear("Rechnung mit negativem Betrag");
  if (invoice.on_behalf_of || (invoice.issuer && invoice.issuer.type !== "self")) return unclear("Rechnung im Namen eines anderen Stripe-Kontos (Connect)");
  if (invoice.automatic_tax?.enabled) return unclear("Steuer aus der automatischen Berechnung (Stripe Tax)");
  if (!invoice.invoice_pdf) return unclear("Stripe nennt kein PDF der Rechnung");
  const taxes = currencyProblem(head.currency) ?? stripeTaxLines(invoice, taxRates);
  if (typeof taxes === "string") return unclear(taxes);
  if (euVatIds(invoice).length > 1) return unclear("Kunde mit mehreren USt-IdNrn. bei Stripe");
  const buyer = buyerOf(invoice);
  const problem = buyerProblem(buyer);
  if (problem) return unclear(problem);
  const treatment = treatmentOf(taxes, buyer);
  if ("reason" in treatment) return unclear(treatment.reason);
  if (treatment.treatment !== "regulaer" && (invoice.shipping_cost || invoice.shipping_details))
    return unclear("Rechnung mit Versand, aber ohne Umsatzsteuer: Lieferung oder sonstige Leistung?");
  const service = servicePeriod(invoice.lines.data);
  return {
    kind: "document",
    document: {
      ...head,
      // Mit einem späteren `effective_at` läge die Fälligkeit vor dem Rechnungsdatum
      dueDate: latestDay([issueDate, ...(invoice.due_date ? [dayOf(invoice.due_date)] : [])]),
      serviceFrom: service?.from ?? null,
      serviceTo: service?.to ?? null,
      taxes,
      taxTreatment: treatment.treatment,
      buyer,
      pdfUrl: invoice.invoice_pdf,
    },
  };
}

export function classifyStripeCreditNote(note: StripeCreditNote, taxRates: ReadonlyMap<string, StripeTaxRate>): StripeClassified<StripeCreditNoteDocument> {
  const issueDate = dayOf(note.effective_at ?? note.created);
  const head = { stripeId: note.id, number: note.number, issueDate, currency: upper(note.currency), voidedOn: voidedDay(note.voided_at) };
  if (note.total === 0) return classifyZero(head, note);
  if (!note.pdf) return { ...head, kind: "unclear", reason: "Stripe nennt kein PDF der Gutschrift" };
  const taxes = currencyProblem(head.currency) ?? stripeTaxLines(note, taxRates);
  if (typeof taxes === "string") return { ...head, kind: "unclear", reason: taxes };
  return { kind: "document", document: { ...head, invoiceId: note.invoice, taxes, pdfUrl: note.pdf } };
}
