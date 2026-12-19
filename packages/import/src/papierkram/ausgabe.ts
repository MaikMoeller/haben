import { type BasisPoints, type Cents, parsePercent, taxIncluded } from "@haben/core";
import { z } from "zod";
import { type LegacyVoucher, lexToCents } from "../lexoffice/map.ts";
import { taxesFromPositions } from "../sevdesk/steuersaetze.ts";
import type { PapierkramRecord } from "./client.ts";

const text = z.string().nullish();
const day = z.iso.date().refine((value) => !value.startsWith("0000"));
const cents = z.number().transform(lexToCents).pipe(z.int());
const id = z.int().positive();

// OpenAPI v1 und die echten Antworten in #416 liefern amount als Belegbetrag.
// invoice_amount ist der Betrag zur Weiterberechnung (OpenAPI-Beispiel mit billing).
const expense = z.object({
  id,
  type: z.literal("expense_voucher"),
  name: text,
  voucher_no: text,
  document_date: day,
  due_date: day.nullish().catch(null),
  state: text,
  description: text,
  provenance: text,
  amount: cents,
  creditor: z
    .object({ id: id.nullish().catch(null), name: text.catch(null) })
    .nullish()
    .catch(null),
  line_items: z.array(z.unknown()).nullish(),
});

const line = z
  .object({
    name: text.catch(null),
    category: text.catch(null),
    amount: cents.nullish().catch(null),
    vat_rate: text.catch(null),
  })
  .catch({});

interface ExpensePosition {
  name: string | null;
  category: string | null;
  gross: Cents | null;
  rate: BasisPoints | null;
}

export interface PapierkramMappedExpense {
  voucher: LegacyVoucher;
  payment: { status: "cancelled" | "unknown"; openAmount: null; paidDate: null; items: [] };
  /** Bei fehlender Steueraufteilung bleibt der Bruttobetrag zur Prüfung erhalten. */
  taxBreakdownKnown: boolean;
  positions: ExpensePosition[];
}

function readPosition(raw: unknown): ExpensePosition {
  const { name, category, amount, vat_rate } = line.parse(raw);
  const rate = vat_rate?.trim().endsWith("%") ? parsePercent(vat_rate) : null;
  return { name: name ?? null, category: category ?? null, gross: amount ?? null, rate: rate != null && rate <= 10_000 ? rate : null };
}

export function readPapierkramExpensePositions(lines: unknown): ExpensePosition[] {
  return Array.isArray(lines) ? lines.map(readPosition) : [];
}

function readTaxes(gross: Cents, positions: ExpensePosition[]): LegacyVoucher["taxes"] | null {
  const taxes: LegacyVoucher["taxes"] = [];
  for (const position of positions) {
    if (position.gross === null || position.rate === null) return null;
    const tax = taxIncluded(position.gross, position.rate) + 0;
    taxes.push({ rate: position.rate, net: position.gross - tax, tax });
  }
  const totalGross = taxes.reduce((sum, position) => sum + position.net + position.tax, 0);
  const totalTax = taxes.reduce((sum, position) => sum + position.tax, 0);
  // Abweichungen zwischen Kopf und Positionen keinem Steuersatz zuordnen.
  return taxes.length > 0 && totalGross === gross ? taxesFromPositions(taxes, gross - totalTax, totalTax) : null;
}

function voucherStatus(state: string | null | undefined): string {
  switch (state) {
    case "canceled":
    case "deleted": // Die OpenAPI zeigt deleted für das Storno mit Gegenbuchung.
      return "voided";
    case "paid":
    case "unpaid":
    case "partially_paid":
      return state;
    default:
      return "unknown";
  }
}

export function mapPapierkramExpense(record: PapierkramRecord): PapierkramMappedExpense {
  const parsed = expense.safeParse(record);
  if (!parsed.success) throw new Error(`Papierkram-Ausgabebeleg ${record.id} enthält ungültige Belegdaten.`);
  const e = parsed.data;
  const positions = readPapierkramExpensePositions(e.line_items);
  // Bei anderer oder fehlender Herkunft ist die Einordnung als inländische Vorsteuer nicht belegt.
  const taxes = e.provenance === "domestic" ? readTaxes(e.amount, positions) : null;
  const tax = taxes?.reduce((sum, bucket) => sum + bucket.tax, 0) ?? 0;
  const status = voucherStatus(e.state);
  return {
    voucher: {
      lexofficeId: `papierkram/expense_voucher/${e.id}`,
      type: e.amount < 0 ? "purchasecreditnote" : "purchaseinvoice",
      direction: "ausgabe",
      number: e.voucher_no ?? "",
      date: e.document_date,
      dueDate: e.due_date ?? null,
      serviceFrom: null,
      serviceTo: null,
      status,
      contactLexofficeId: e.creditor?.id == null ? null : String(e.creditor.id),
      contactName: e.creditor?.name ?? "",
      currency: "EUR",
      gross: e.amount,
      net: e.amount - tax,
      tax,
      taxes: taxes ?? [],
      categories: [],
      fileIds: [],
      remark: e.description || e.name || "",
    },
    // Der Belegstatus enthält weder Datum noch Bestandteile der Zahlung.
    payment: { status: status === "voided" ? "cancelled" : "unknown", openAmount: null, paidDate: null, items: [] },
    taxBreakdownKnown: taxes !== null,
    positions,
  };
}
