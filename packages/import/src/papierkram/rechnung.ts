import { type Cents, parseEuro, parsePercent, taxIncluded, taxOf } from "@haben/core";
import { z } from "zod";
import { type LegacyVoucher, lexToCents } from "../lexoffice/map.ts";
import { taxesFromPositions } from "../sevdesk/steuersaetze.ts";
import type { PapierkramRecord } from "./client.ts";

const text = z.string().trim().nullish();
const day = z.iso.date().refine((value) => !value.startsWith("0000"));
const cents = z
  .union([
    z.number(),
    z
      .string()
      .trim()
      .regex(/^-?\d+(?:\.\d{1,2})?$/),
  ])
  .transform((value) => (typeof value === "number" ? lexToCents(value) : parseEuro(value)))
  .pipe(z.number().int());

// Die OpenAPI beschreibt das Detail. Datentyp und Bedeutung des Zahlbetrags stammen aus den echten Antworten in #416.
const invoice = z.object({
  id: z.number().int().positive(),
  type: z.literal("invoice"),
  type_of: text,
  state: text,
  invoice_no: text,
  document_date: day,
  due_date: text,
  supply_date: text,
  paid_at_date: text,
  gross: z.boolean().nullish(),
  total_net: cents,
  total_vat: cents,
  total_gross: cents,
  down_payment_total_gross: cents.nullish(),
  outstanding_amount: cents.nullish(),
  customer: z.object({ id: z.number().int().positive(), name: text }).nullish(),
  billing: z.object({ company: text, contact_person: text }).nullish(),
  description: text,
  name: text,
  document_charges: z.array(z.unknown()).nullish(),
  line_items: z.array(z.unknown()).nullish(),
});

const lineGroup = z.object({ type_of: z.literal("group") });
const linePosition = z.object({
  type_of: z.literal("position"),
  vat_rate: z.string().trim(),
  total_net: cents,
  total_vat: cents,
  total_gross: cents,
});
const documentCharge = z.object({
  type_of: z.enum(["document_discount", "document_surcharge"]),
  discount_calculated: cents.pipe(z.number().nonnegative()),
});
type Invoice = z.infer<typeof invoice>;
type TaxBucket = LegacyVoucher["taxes"][number];

export interface PapierkramMappedInvoice {
  voucher: LegacyVoucher;
  /** Ausgleichsdatum laut Papierkram, ohne belegte Einzelzahlungen. */
  payment: {
    status: "balanced" | "unknown" | "cancelled";
    openAmount: 0 | null;
    paidDate: string | null;
    items: [];
  };
  /** Zahlbetrag nach Abzug der Abschläge, unabhängig vom Zahlungsstand. */
  amountDue: Cents;
  /** Bei fehlender Steueraufteilung bleiben die Kopfsummen des Originalbelegs im Archiv. */
  taxBreakdownKnown: boolean;
}

function calendarDate(value: string | null | undefined): string | null {
  const parsed = day.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function serviceDate(value: string | null | undefined): string | null {
  // Die OpenAPI zeigt auch einen Zeitstempel mit Ortszeit. In der Praxis ist das Feld teilweise Freitext.
  const timestamp = /^(\d{4}-\d{2}-\d{2}) \d{2}:\d{2}:\d{2} [+-]\d{4}$/.exec(value ?? "");
  return calendarDate(timestamp?.[1] ?? value);
}

function readPositions(lines: NonNullable<Invoice["line_items"]>): TaxBucket[] | null {
  const positions: TaxBucket[] = [];
  for (const line of lines) {
    if (lineGroup.safeParse(line).success) continue;
    const parsed = linePosition.safeParse(line);
    if (!parsed.success) return null;
    const { vat_rate, total_net, total_vat, total_gross } = parsed.data;
    const rate = vat_rate === "0% Ohne USt (Kleinunternehmer)" ? 0 : parsePercent(vat_rate);
    if (rate === null || (rate === 0 && total_vat !== 0) || Math.abs(total_net + total_vat - total_gross) > 1) return null;
    positions.push({ rate, net: total_net, tax: total_vat });
  }
  return positions;
}

function documentAdjustment(charges: unknown[]): Cents | null {
  return charges.reduce<Cents | null>((total, charge) => {
    if (total === null) return null;
    const parsed = documentCharge.safeParse(charge);
    if (!parsed.success) return null;
    const { type_of, discount_calculated } = parsed.data;
    return total + (type_of === "document_discount" ? -discount_calculated : discount_calculated);
  }, 0);
}

function headTaxes(i: Invoice): TaxBucket[] | null {
  if (!i.line_items || Math.abs(i.total_net + i.total_vat - i.total_gross) > 1) return null;
  const positions = readPositions(i.line_items);
  if (!positions?.length) return i.total_net === 0 && i.total_vat === 0 && i.total_gross === 0 && positions ? [] : null;
  const rates = new Set(positions.map((position) => position.rate));
  if (rates.size === 1 && rates.has(0) && i.total_vat !== 0) return null;
  const net = i.total_gross - i.total_vat;
  const lineNet = positions.reduce((sum, position) => sum + position.net, 0);
  const lineTax = positions.reduce((sum, position) => sum + position.tax, 0);
  // Kopf- und Positionssummen können getrennt gerundet sein. Pro Wert kann bis zu ein halber Cent Rundung anfallen.
  const tolerance = Math.floor((positions.length + 1) / 2);
  if (!i.document_charges?.length) {
    return Math.abs(lineNet - net) <= tolerance && Math.abs(lineTax - i.total_vat) <= tolerance ? taxesFromPositions(positions, net, i.total_vat) : null;
  }
  if (lineNet === net && lineTax === i.total_vat) {
    return taxesFromPositions(positions, net, i.total_vat);
  }
  // Zu- und Abschläge sind im Kopf schon enthalten. Nur bei einem Satz ist ihre Aufteilung eindeutig.
  if (rates.size !== 1 || i.gross == null) return null;
  const adjustment = documentAdjustment(i.document_charges);
  if (adjustment === null) return null;
  const actualAdjustment = i.gross ? i.total_gross - lineNet - lineTax : i.total_net - lineNet;
  const rate = positions[0]!.rate;
  const taxAdjustment = i.gross ? taxIncluded(adjustment, rate) : taxOf(adjustment, rate);
  return Math.abs(actualAdjustment - adjustment) <= tolerance && Math.abs(i.total_vat - lineTax - taxAdjustment) <= tolerance
    ? taxesFromPositions(positions, net, i.total_vat)
    : null;
}

function amounts(i: Invoice) {
  const deduction = i.down_payment_total_gross ?? 0;
  const expectedDue = i.total_gross + deduction;
  const amountDue = i.outstanding_amount ?? expectedDue;
  const taxes = headTaxes(i);
  const original = { gross: i.total_gross, tax: i.total_vat, net: i.total_gross - i.total_vat };
  const unknown = { ...original, taxes: [], amountDue, taxBreakdownKnown: false };
  if (!taxes || Math.abs(amountDue - expectedDue) > 1 || (i.type_of === "closing" && i.down_payment_total_gross == null)) return unknown;
  if (deduction === 0) return { ...original, taxes, amountDue, taxBreakdownKnown: true };
  const singleRate = taxes.length === 1 ? taxes[0] : undefined;
  if (i.type_of !== "closing" || deduction > 0 || !singleRate) return unknown;
  const tax = i.total_vat + taxIncluded(deduction, singleRate.rate);
  const net = amountDue - tax;
  return { gross: amountDue, tax, net, taxes: [{ rate: singleRate.rate, net, tax }], amountDue, taxBreakdownKnown: true };
}

export function mapPapierkramInvoice(record: PapierkramRecord): PapierkramMappedInvoice {
  const parsed = invoice.safeParse(record);
  if (!parsed.success) throw new Error(`Papierkram-Rechnung ${record.id} enthält ungültige Rechnungsdaten.`);
  const i = parsed.data;
  const paid = i.state === "paid" || i.state === "overpaid";
  const cancelled = i.state === "canceled";
  const paidDate = paid ? calendarDate(i.paid_at_date) : null;
  const service = serviceDate(i.supply_date);
  const { amountDue, taxBreakdownKnown, ...voucherAmounts } = amounts(i);
  return {
    voucher: {
      lexofficeId: `papierkram/invoice/${i.id}`,
      type: i.type_of === "down_payment" ? "downpaymentinvoice" : i.total_gross < 0 ? "creditnote" : "invoice",
      direction: "einnahme",
      number: i.invoice_no ?? "",
      date: i.document_date,
      dueDate: calendarDate(i.due_date),
      serviceFrom: service,
      serviceTo: service,
      status: cancelled ? "voided" : paid ? "paid" : i.state === "draft" ? "draft" : "unknown",
      contactLexofficeId: i.customer ? String(i.customer.id) : null,
      contactName: i.billing?.company || i.customer?.name || i.billing?.contact_person || "",
      currency: "EUR",
      ...voucherAmounts,
      categories: [],
      fileIds: [],
      remark: i.description || i.name || "",
    },
    payment: { status: cancelled ? "cancelled" : paidDate ? "balanced" : "unknown", openAmount: paidDate ? 0 : null, paidDate, items: [] },
    amountDue,
    taxBreakdownKnown,
  };
}
