import { z } from "zod";

/*
 * Zod-Schemas für die Antworten der MOCO-REST-API v1 (https://everii-group.github.io/mocoapp-api-docs/, Abschnitte
 * companies, contacts, invoices, invoice_payments, offers, projects, project_recurring_expenses; Stand Dezember 2026).
 *
 * Grundsätze wie bei Lexoffice, sevDesk und FastBill:
 * - Alle Objekte sind "loose": unbekannte Felder bleiben erhalten, keine Transforms, keine Defaults.
 *   Das geparste Objekt lässt sich unverändert archivieren.
 * - Beträge kommen laut Doku als Zahl, paid_total einer Zahlung im Beispiel als Text: beides wird akzeptiert,
 *   umgerechnet wird erst in map.ts.
 */

const str = z.string().nullish();
const numeric = z.union([z.string(), z.number()]).nullish();
const id = z.union([z.string(), z.number()]);
const flag = z.boolean().nullish();

export const mocoSessionSchema = z.looseObject({ id: id.nullish(), uuid: str });
export type MocoSession = z.infer<typeof mocoSessionSchema>;

// ---------------------------------------------------------------- Firmen und Personen

export const mocoCompanySchema = z.looseObject({
  id,
  /** customer | supplier | organization */
  type: str,
  name: str,
  /** Kundennummer, z. B. "K0405" */
  identifier: numeric,
  email: str,
  phone: str,
  /** Rechnungsadresse als ein Text mit Zeilenumbrüchen, nicht in Felder geteilt */
  address: str,
  /** ISO 3166-1 alpha-2 */
  country_code: str,
  vat_identifier: str,
  /** Nur bei Kunden: Steuersatz in Prozent und ob Reverse Charge bzw. innergemeinschaftlich (Vorgabe für Rechnungen) */
  customer_vat: z.looseObject({ tax: numeric, reverse_charge: flag, intra_eu: flag }).nullish(),
  /** Die eigene Firma im MOCO-Konto */
  intern: flag,
  active: flag,
  archived_on: str,
});
export type MocoCompany = z.infer<typeof mocoCompanySchema>;

export const mocoPersonSchema = z.looseObject({
  id,
  firstname: str,
  lastname: str,
  job_position: str,
  work_email: str,
  work_phone: str,
  mobile_phone: str,
  company: z.looseObject({ id: id.nullish(), name: str }).nullish(),
});
export type MocoPerson = z.infer<typeof mocoPersonSchema>;

// ---------------------------------------------------------------- Rechnungen und Zahlungen

export const mocoInvoicePaymentSchema = z.looseObject({
  id,
  date: str,
  paid_total: numeric,
  currency: str,
  invoice: z.looseObject({ id: id.nullish(), identifier: str }).nullish(),
});
export type MocoInvoicePayment = z.infer<typeof mocoInvoicePaymentSchema>;

export const mocoInvoiceSchema = z.looseObject({
  id,
  customer_id: id.nullish(),
  /** Rechnungsnummer; bei Entwürfen leer */
  identifier: str,
  date: str,
  due_date: str,
  service_period_from: str,
  service_period_to: str,
  /** draft | created | sent | partially_paid | paid | overdue | ignored */
  status: str,
  /** An der stornierten Rechnung: true, dazu reversal_invoice_id */
  reversed: flag,
  reversal_invoice_id: id.nullish(),
  /** An der Stornorechnung: true, dazu reversed_invoice_id */
  reversal: flag,
  reversed_invoice_id: id.nullish(),
  title: str,
  recipient_address: str,
  currency: str,
  net_total: numeric,
  /** Steuersatz der ganzen Rechnung in Prozent; MOCO kennt keinen Satz je Position */
  tax: numeric,
  gross_total: numeric,
  updated_at: str,
});
export type MocoInvoice = z.infer<typeof mocoInvoiceSchema>;

// ---------------------------------------------------------------- Angebote

export const mocoOfferSchema = z.looseObject({
  id,
  identifier: str,
  date: str,
  title: str,
  /** created | sent | accepted | partially_billed | billed | archived */
  status: str,
  currency: str,
  net_total: numeric,
  tax: numeric,
  gross_total: numeric,
  company: z.looseObject({ id: id.nullish(), name: str }).nullish(),
  recipient_address: str,
});
export type MocoOffer = z.infer<typeof mocoOfferSchema>;

// ---------------------------------------------------------------- Zeiten und Projekte

const ref = z.looseObject({ id: id.nullish(), name: str }).nullish();

/** Zeiteintrag („activity“); seconds ist die abrechenbare Dauer, worked_seconds die gearbeitete */
export const mocoActivitySchema = z.looseObject({
  id,
  date: str,
  seconds: numeric,
  worked_seconds: numeric,
  description: str,
  billed: flag,
  billable: flag,
  invoice_id: id.nullish(),
  project: ref,
  task: ref,
  customer: ref,
  user: z.looseObject({ id: id.nullish(), firstname: str, lastname: str }).nullish(),
  /** In der Währung des Projekts; hängt von dessen billing_variant ab (Projekt, Leistung oder Mitarbeiter) */
  hourly_rate: numeric,
  timer_started_at: str,
});
export type MocoActivity = z.infer<typeof mocoActivitySchema>;

export const mocoProjectSchema = z.looseObject({
  id,
  /** Projektnummer, z. B. "P001" */
  identifier: str,
  name: str,
  customer: ref,
  currency: str,
  /** Festpreis: MOCO rechnet über das Budget ab, nicht nach Stunden */
  fixed_price: flag,
  /** false: archiviert, in MOCO abgeschlossen */
  active: flag,
});
export type MocoProject = z.infer<typeof mocoProjectSchema>;

/** Wiederkehrende Zusatzleistung eines Projekts (GET /recurring_expenses); Preise netto in der Währung des Projekts */
export const mocoRecurringExpenseSchema = z.looseObject({
  id,
  start_date: str,
  /** leer: unbegrenzt */
  finish_date: str,
  recur_next_date: str,
  /** weekly | biweekly | monthly | quarterly | biannual | annual */
  period: str,
  title: str,
  /** HTML */
  description: str,
  quantity: numeric,
  unit: str,
  unit_price: numeric,
  currency: str,
  billable: flag,
  /** none | forward | backward */
  service_period_direction: str,
  project: z.looseObject({ id: id.nullish(), name: str }).nullish(),
});
export type MocoRecurringExpense = z.infer<typeof mocoRecurringExpenseSchema>;

export interface MocoFile {
  bytes: Uint8Array;
  mimeType: string;
  filename: string | null;
}
