import { BELEG_POSITIONEN_MAX } from "../../../lib/belegpositionsgrenze.ts";
import { jeReferenz } from "../../../lib/referenzen.ts";
import { INVOICE_RECURRENCE_PATTERN, isRecurringCalendarDate, PAYMENT_METHODS, PRICE_MODES, SERVICE_PERIOD_KEYS, TAX_TREATMENT_KEYS } from "@haben/core";
import { z } from "zod";
import { vertragslaufzeitSchema } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { arbeitsanteilIssues, draftLineSchema, invoiceDraftLineSchema } from "./draft-line.ts";
import { referenceFieldsSchema } from "./order-references.ts";
import { outgoingTaxDetailsSchema } from "./tax-details.ts";

const recurringLines = <Line extends typeof draftLineSchema>(line: Line) =>
  z.array(line).min(1, "Mindestens eine Position").max(BELEG_POSITIONEN_MAX).superRefine(arbeitsanteilIssues);
const recurringLineSchema = draftLineSchema.extend(invoiceDraftLineSchema.pick({ kost1Id: true, kost2Id: true }).shape);

const isoDate = z.iso.date().refine(isRecurringCalendarDate, "Wähle ein Datum mit einem Jahr von 0001 bis 9999.");

export const recurringIntervalSchema = z
  .string()
  .regex(INVOICE_RECURRENCE_PATTERN, "Intervall nicht unterstützt.")
  .describe("Abstand als Dauer nach ISO 8601: P1W, P2W, P4W oder PnM bzw. PnY mit positiver ganzer Anzahl n.");

export const recurringInputSchema = z.object({
  name: z.string().trim().min(1, "Bezeichnung fehlt").max(200),
  active: z.boolean(),
  contactId: z.uuid(),
  format: z.enum(["zugferd", "xrechnung-cii", "xrechnung-ubl"]),
  paymentTermDays: z.number().int().min(0).max(120),
  /** Einleitung über den Positionen; Platzhalter wie bei den Positionen */
  intro: z.string().max(2000).default(""),
  note: z.string().max(2000),
  propertyRetention: z.boolean().default(false),
  /** Positionen gegliedert nummeriert (#2259); die REST-API setzt es nicht */
  groupedNumbering: z.boolean().default(false),
  ...referenceFieldsSchema,
  taxTreatment: z.enum(TAX_TREATMENT_KEYS),
  exemptionReason: z.string().trim().max(300),
  taxDetails: outgoingTaxDetailsSchema,
  /** Einzelpreise netto oder brutto inkl. USt */
  priceMode: z.enum(PRICE_MODES).default("netto"),
  lines: recurringLines(recurringLineSchema),
  /** Abstand als Dauer nach ISO 8601, etwa P1W oder P3M (#1691) */
  recurrence: recurringIntervalSchema,
  nextDate: isoDate,
  endDate: isoDate.nullable(),
  servicePeriod: z
    .enum(SERVICE_PERIOD_KEYS)
    .describe(
      "Leistungszeitraum der erzeugten Rechnung in ganzen Monaten, bei Wochen, ab und vortag in Tagen: laufend = ab dem Rechnungsmonat; ab = ab dem Rechnungsdatum bis zum Tag vor dem nächsten Termin; folgend = ab dem Monat danach (bei Wochen ab dem nächsten Termin); vorher = die Monate davor; vortag = ab dem vorigen Termin bis zum Tag vor dem Rechnungsdatum; bis = bis einschließlich Rechnungsmonat; keiner = ohne",
    ),
  mode: z.enum(["entwurf", "festschreiben"]),
  /** Nur mit festschreiben wirksam */
  sendByMail: z.boolean().default(false),
  /** Überweisung oder Lastschrift (#445); fehlt = Überweisung */
  paymentMethod: z.enum(PAYMENT_METHODS).default("ueberweisung"),
  /** Markenprofil der Rechnungen (#245); null = das des Kunden, sonst das Standardprofil. Die REST-API setzt es nicht */
  letterheadProfileId: z.uuid().nullable().default(null),
  /** Ansprechpartner des Kunden auf den Rechnungen (#3465); null = keiner. Die REST-API setzt ihn nicht */
  contactPersonId: z.uuid().nullable().default(null),
  /** Laufzeit und Kündigung des Vertrags (#4050); fehlt = unverändert. Die REST-API setzt sie nicht */
  laufzeit: vertragslaufzeitSchema.optional(),
  /** Angebot, dessen laufende Positionen die Vorlage übernimmt (#4218); nur beim Anlegen */
  quoteId: z.uuid().nullish(),
});

export type RecurringInput = z.input<typeof recurringInputSchema>;

const { shape } = recurringInputSchema;

/** Beim Ändern bleibt eine Referenz, die nicht genannt ist, statt mit der Vorgabe leer zu werden */
const referenzenOhneVorgabe = jeReferenz((feld) => shape[feld].removeDefault());

export const recurringPatchSchema = recurringInputSchema
  .omit({ active: true, mode: true, sendByMail: true, groupedNumbering: true, letterheadProfileId: true, contactPersonId: true, laufzeit: true, quoteId: true })
  .extend({
    // Wie bisher: die REST-API hat keine Kostenzuordnungen an Positionen.
    lines: recurringLines(draftLineSchema),
    intro: recurringInputSchema.shape.intro.removeDefault(),
    propertyRetention: recurringInputSchema.shape.propertyRetention.removeDefault(),
    taxDetails: recurringInputSchema.shape.taxDetails.removeDefault(),
    priceMode: recurringInputSchema.shape.priceMode.removeDefault(),
    paymentMethod: recurringInputSchema.shape.paymentMethod.removeDefault(),
    ...referenzenOhneVorgabe,
  })
  .partial()
  .strict();
