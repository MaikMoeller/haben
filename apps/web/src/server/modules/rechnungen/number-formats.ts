import { numberFormatError, usesCustomerNumber } from "@haben/core";
import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { loadCompany, type Company } from "../stammdaten/index.ts";
import { seedCustomerCirclesFromForeign } from "./fremdnummer-kreis.ts";
import { lockMonthlyCounterCircles, lockYearlyCounterCircles, seedYearlyCounters, startMonthlyCounter } from "./number-counter-seeds.ts";
import { counterContacts, lockNumbering, seedCustomerCircles, startRunning, type NumberKind } from "./number-counter.ts";

/** Nummernformate für Rechnungen, Angebote, Auftragsbestätigungen und Lieferscheine; sie gelten für alles, was ab dann festgeschrieben wird */

export class NumberFormatError extends UserError {}

export interface NumberFormats {
  invoice: string;
  quote: string;
  /** Zähler läuft über den Jahreswechsel weiter (#328); fehlt = unverändert */
  invoiceRunning?: boolean;
  quoteRunning?: boolean;
  /** Zähler beginnt je Monat neu (#3632); fehlt = unverändert */
  invoiceMonthly?: boolean;
  quoteMonthly?: boolean;
  orderConfirmationMonthly?: boolean;
  deliveryNoteMonthly?: boolean;
  /** Jeder Kunde bekommt einen eigenen Nummernkreis (#1426); fehlt = unverändert */
  invoicePerCustomer?: boolean;
  quotePerCustomer?: boolean;
  /** Lieferscheine (#2479) und Auftragsbestätigungen (#3610), ohne Zähler je Kunde; fehlt = unverändert */
  deliveryNote?: string;
  deliveryNoteRunning?: boolean;
  orderConfirmation?: string;
  orderConfirmationRunning?: boolean;
}

/** Was putNumberFormats über den bisherigen Stand wissen muss */
export type CurrentNumberFormats = Pick<
  Company,
  | "invoiceNumberFormat"
  | "quoteNumberFormat"
  | "invoiceCounterRunning"
  | "invoiceCounterMonthly"
  | "quoteCounterRunning"
  | "quoteCounterMonthly"
  | "invoiceCounterPerCustomer"
  | "quoteCounterPerCustomer"
  | "orderConfirmationNumberFormat"
  | "orderConfirmationCounterRunning"
  | "orderConfirmationCounterMonthly"
  | "deliveryNoteNumberFormat"
  | "deliveryNoteCounterRunning"
  | "deliveryNoteCounterMonthly"
>;

export async function saveNumberFormats(actor: string, formats: NumberFormats): Promise<void> {
  const company = await loadCompany();
  await withActor(actor, (tx) => putNumberFormats(tx, formats, company));
}

/** Den durchlaufenden Kreis für den gemeinsamen und jeden vorhandenen Kundenkreis dieser Art hinter dessen Jahresnummer starten */
async function startCircles(tx: Tx, kind: NumberKind, fromMonthly = false): Promise<void> {
  await startRunning(tx, kind, null, fromMonthly);
  for (const contactId of await counterContacts(tx, kind)) await startRunning(tx, kind, contactId, fromMonthly);
}

function validateNumberFormatSettings(settings: readonly { label: string; format: string; monthly: boolean; running: boolean; perCustomer: boolean }[]): void {
  for (const { label, format, monthly, running, perCustomer } of settings) {
    if (monthly && running) throw new NumberFormatError(`Der monatliche Zähler für ${label} kann nicht zugleich über den Jahreswechsel weiterlaufen.`);
    const problem = numberFormatError(format, { requireYear: !(running && !monthly), allowCustomer: true, requireCustomer: perCustomer });
    if (problem) throw new NumberFormatError(`Nummernformat für ${label}: ${problem}`);
    if (monthly && (!format.includes("{MM}") || !/\{JJ(?:JJ)?\}/.test(format))) {
      throw new NumberFormatError(`Nummernformat für ${label}: Der monatliche Zähler braucht {MM} und das Jahr ({JJJJ} oder {JJ}).`);
    }
  }
}

async function synchronizeCounters(
  tx: Tx,
  state: {
    invoice: string;
    quote: string;
    deliveryNote: string;
    orderConfirmation: string;
    invoiceMonthly: boolean;
    quoteMonthly: boolean;
    orderConfirmationMonthly: boolean;
    deliveryNoteMonthly: boolean;
    invoiceRunning: boolean;
    quoteRunning: boolean;
    orderConfirmationRunning: boolean;
    deliveryNoteRunning: boolean;
    invoicePerCustomer: boolean;
    quotePerCustomer: boolean;
    current: CurrentNumberFormats;
  },
): Promise<void> {
  const {
    invoice,
    quote,
    deliveryNote,
    orderConfirmation,
    invoiceMonthly,
    quoteMonthly,
    orderConfirmationMonthly,
    deliveryNoteMonthly,
    invoiceRunning,
    quoteRunning,
    orderConfirmationRunning,
    deliveryNoteRunning,
    invoicePerCustomer,
    quotePerCustomer,
    current,
  } = state;
  const seedInvoices = invoicePerCustomer && !current.invoiceCounterPerCustomer && usesCustomerNumber(current.invoiceNumberFormat);
  const seedQuotes = quotePerCustomer && !current.quoteCounterPerCustomer && usesCustomerNumber(current.quoteNumberFormat);
  const startInvoices = invoiceRunning && (!current.invoiceCounterRunning || (invoicePerCustomer && !current.invoiceCounterPerCustomer));
  const startMonthlyInvoices = invoiceMonthly && !current.invoiceCounterMonthly;
  const resumeYearlyInvoices = current.invoiceCounterMonthly && !invoiceMonthly && !invoiceRunning;
  const startMonthlyQuotes = quoteMonthly && !current.quoteCounterMonthly;
  const resumeYearlyQuotes = current.quoteCounterMonthly && !quoteMonthly && !quoteRunning;
  const startQuotes = quoteRunning && (!current.quoteCounterRunning || (quotePerCustomer && !current.quoteCounterPerCustomer));
  const startConfirmations = orderConfirmationRunning && !current.orderConfirmationCounterRunning;
  const startDeliveryNotes = deliveryNoteRunning && !current.deliveryNoteCounterRunning;
  const startMonthlyConfirmations = orderConfirmationMonthly && !current.orderConfirmationCounterMonthly;
  const startMonthlyDeliveryNotes = deliveryNoteMonthly && !current.deliveryNoteCounterMonthly;
  const resumeYearlyConfirmations = current.orderConfirmationCounterMonthly && !orderConfirmationMonthly && !orderConfirmationRunning;
  const resumeYearlyDeliveryNotes = current.deliveryNoteCounterMonthly && !deliveryNoteMonthly && !deliveryNoteRunning;
  if (
    seedInvoices ||
    seedQuotes ||
    startInvoices ||
    startQuotes ||
    startConfirmations ||
    startDeliveryNotes ||
    startMonthlyInvoices ||
    resumeYearlyInvoices ||
    startMonthlyQuotes ||
    resumeYearlyQuotes ||
    startMonthlyConfirmations ||
    startMonthlyDeliveryNotes ||
    resumeYearlyConfirmations ||
    resumeYearlyDeliveryNotes
  ) {
    for (const kind of ["rechnung", "angebot", "auftragsbestaetigung", "lieferschein"] as const) await lockNumbering(tx, kind, 0, null);
  }
  // Alle Monats- und Jahreskreise für diesen Speichervorgang vor der ersten Audit-Kettensperre sammeln und sperren.
  // Sonst könnte eine Belegart bereits die Kette halten, während die nächste noch auf ihren Nummernkreis wartet.
  if (startMonthlyInvoices) await lockMonthlyCounterCircles(tx, "rechnung", invoice, invoicePerCustomer);
  if (startMonthlyQuotes) await lockMonthlyCounterCircles(tx, "angebot", quote, quotePerCustomer);
  if (startMonthlyConfirmations) await lockMonthlyCounterCircles(tx, "auftragsbestaetigung", orderConfirmation, false);
  if (startMonthlyDeliveryNotes) await lockMonthlyCounterCircles(tx, "lieferschein", deliveryNote, false);
  if (resumeYearlyInvoices) await lockYearlyCounterCircles(tx, "rechnung", invoicePerCustomer);
  if (resumeYearlyQuotes) await lockYearlyCounterCircles(tx, "angebot", quotePerCustomer);
  if (resumeYearlyConfirmations) await lockYearlyCounterCircles(tx, "auftragsbestaetigung", false);
  if (resumeYearlyDeliveryNotes) await lockYearlyCounterCircles(tx, "lieferschein", false);
  // startMonthlyCounter übernimmt beim gleichzeitigen Wechsel auf Monats- und Kundenzähler bereits passende
  // Rechnungen samt Fremdrechnungen. Die alten Seed-Funktionen nehmen die Audit-Kette vor Kundekreisen und würden
  // hier nach der Monatskreis-Sperre die Reihenfolge umkehren.
  if (seedInvoices && !startMonthlyInvoices) await seedCustomerCircles(tx, "rechnung", invoiceRunning, invoiceMonthly);
  if (invoicePerCustomer && !current.invoiceCounterPerCustomer && !startMonthlyInvoices) {
    await seedCustomerCirclesFromForeign(tx, invoice, invoiceRunning, invoiceMonthly);
  }
  if (seedQuotes && !startMonthlyQuotes) await seedCustomerCircles(tx, "angebot", quoteRunning, quoteMonthly);
  if (startMonthlyInvoices) await startMonthlyCounter(tx, "rechnung", invoice, invoicePerCustomer, true);
  if (startInvoices) await startCircles(tx, "rechnung", current.invoiceCounterMonthly);
  if (startMonthlyQuotes) await startMonthlyCounter(tx, "angebot", quote, quotePerCustomer, true);
  if (startMonthlyConfirmations) await startMonthlyCounter(tx, "auftragsbestaetigung", orderConfirmation, false, true);
  if (startMonthlyDeliveryNotes) await startMonthlyCounter(tx, "lieferschein", deliveryNote, false, true);
  if (resumeYearlyInvoices) await seedYearlyCounters(tx, "rechnung", invoicePerCustomer, true);
  if (resumeYearlyQuotes) await seedYearlyCounters(tx, "angebot", quotePerCustomer, true);
  if (resumeYearlyConfirmations) await seedYearlyCounters(tx, "auftragsbestaetigung", false, true);
  if (resumeYearlyDeliveryNotes) await seedYearlyCounters(tx, "lieferschein", false, true);
  if (startQuotes) await startCircles(tx, "angebot", current.quoteCounterMonthly);
  if (startConfirmations) await startRunning(tx, "auftragsbestaetigung", null, current.orderConfirmationCounterMonthly);
  if (startDeliveryNotes) await startRunning(tx, "lieferschein", null, current.deliveryNoteCounterMonthly);
}

/** saveNumberFormats in der Transaktion des Aufrufers; `current` sagt, wie die Formate bisher lauten und welche Zähler schon über den Jahreswechsel laufen und je Kunde kreisen */
export async function putNumberFormats(tx: Tx, formats: NumberFormats, current: CurrentNumberFormats): Promise<void> {
  const invoice = formats.invoice.trim();
  const quote = formats.quote.trim();
  const deliveryNote = formats.deliveryNote?.trim() ?? current.deliveryNoteNumberFormat;
  const orderConfirmation = formats.orderConfirmation?.trim() ?? current.orderConfirmationNumberFormat;
  const invoiceMonthly = formats.invoiceMonthly ?? current.invoiceCounterMonthly;
  const quoteMonthly = formats.quoteMonthly ?? current.quoteCounterMonthly;
  const orderConfirmationMonthly = formats.orderConfirmationMonthly ?? current.orderConfirmationCounterMonthly;
  const deliveryNoteMonthly = formats.deliveryNoteMonthly ?? current.deliveryNoteCounterMonthly;
  const requestedInvoiceRunning = formats.invoiceRunning ?? current.invoiceCounterRunning;
  const requestedQuoteRunning = formats.quoteRunning ?? current.quoteCounterRunning;
  const requestedOrderConfirmationRunning = formats.orderConfirmationRunning ?? current.orderConfirmationCounterRunning;
  const requestedDeliveryNoteRunning = formats.deliveryNoteRunning ?? current.deliveryNoteCounterRunning;
  const invoiceRunning = requestedInvoiceRunning && !invoiceMonthly;
  const quoteRunning = requestedQuoteRunning && !quoteMonthly;
  const orderConfirmationRunning = requestedOrderConfirmationRunning && !orderConfirmationMonthly;
  const deliveryNoteRunning = requestedDeliveryNoteRunning && !deliveryNoteMonthly;
  const invoicePerCustomer = formats.invoicePerCustomer ?? current.invoiceCounterPerCustomer;
  const quotePerCustomer = formats.quotePerCustomer ?? current.quoteCounterPerCustomer;
  validateNumberFormatSettings([
    { label: "Rechnungen", format: invoice, monthly: invoiceMonthly, running: requestedInvoiceRunning, perCustomer: invoicePerCustomer },
    { label: "Angebote", format: quote, monthly: quoteMonthly, running: requestedQuoteRunning, perCustomer: quotePerCustomer },
    {
      label: "Auftragsbestätigungen",
      format: orderConfirmation,
      monthly: orderConfirmationMonthly,
      running: requestedOrderConfirmationRunning,
      perCustomer: false,
    },
    { label: "Lieferscheine", format: deliveryNote, monthly: deliveryNoteMonthly, running: requestedDeliveryNoteRunning, perCustomer: false },
  ]);
  await synchronizeCounters(tx, {
    invoice,
    quote,
    deliveryNote,
    orderConfirmation,
    invoiceMonthly,
    quoteMonthly,
    orderConfirmationMonthly,
    deliveryNoteMonthly,
    invoiceRunning: requestedInvoiceRunning,
    quoteRunning: requestedQuoteRunning,
    orderConfirmationRunning: requestedOrderConfirmationRunning,
    deliveryNoteRunning: requestedDeliveryNoteRunning,
    invoicePerCustomer,
    quotePerCustomer,
    current,
  });
  await tx
    .update(schema.company)
    .set({
      invoiceNumberFormat: invoice,
      quoteNumberFormat: quote,
      invoiceCounterRunning: invoiceRunning,
      invoiceCounterMonthly: invoiceMonthly,
      quoteCounterRunning: quoteRunning,
      quoteCounterMonthly: quoteMonthly,
      invoiceCounterPerCustomer: invoicePerCustomer,
      quoteCounterPerCustomer: quotePerCustomer,
      orderConfirmationCounterRunning: orderConfirmationRunning,
      orderConfirmationCounterMonthly: orderConfirmationMonthly,
      deliveryNoteCounterRunning: deliveryNoteRunning,
      deliveryNoteCounterMonthly: deliveryNoteMonthly,
      deliveryNoteNumberFormat: deliveryNote,
      orderConfirmationNumberFormat: orderConfirmation,
      updatedAt: new Date(),
    })
    .where(eq(schema.company.id, 1));
}
