import { invoiceRecurrenceDueDate, RECURRING_DUE_DATE_ERROR } from "@haben/core";
import { texts } from "@haben/dokumente";
import { z } from "zod";
import { jeReferenz } from "../../../lib/referenzen.ts";
import { db } from "../../db/index.ts";
import { kontaktBankverbindung, kontaktMarkenprofil, loadCompany } from "../stammdaten/index.ts";
import { type DocumentPreview, documentPreview, documentPreviewSchema } from "./document-preview.ts";
import { effectivePriceMode } from "./draft-schema.ts";
import { RecurringError } from "./recurring-error.ts";
import { recurringInputSchema } from "./recurring-schema.ts";
import { rechnungenZurVorlage } from "./recurring-termin.ts";

/*
 * Vorschau der nächsten Rechnung in der Vorlage (#3829): dasselbe Blatt wie im Rechnungseditor, aus dem ungespeicherten
 * Formular. Die Rechnung kommt aus derselben Funktion wie im Lauf. Angelegt wird nichts und keine Nummer vergeben; wie
 * im Entwurfs-PDF steht dort „ENTWURF“, denn die Nummer entsteht erst beim Festschreiben.
 */

/** Wie die Vorschau der Belegeditoren: Kunde und Positionen dürfen noch fehlen; Termin, Abstand und Zahlungsziel braucht das Blatt, mit den Grenzen der Vorlage */
export const recurringPreviewSchema = documentPreviewSchema
  .pick({
    contactId: true,
    contactPersonId: true,
    letterheadProfileId: true,
    lines: true,
    intro: true,
    note: true,
    propertyRetention: true,
    groupedNumbering: true,
    ...jeReferenz(() => true as const),
    taxTreatment: true,
    exemptionReason: true,
    taxDetails: true,
    priceMode: true,
  })
  .extend(recurringInputSchema.pick({ paymentTermDays: true, paymentMethod: true, recurrence: true, nextDate: true, servicePeriod: true }).shape)
  // Vom Formular nach derselben Regel wie beim Speichern (recurringAnchorDay)
  .extend({ anchorDay: z.number().int().min(1).max(31) });

export type RecurringPreviewInput = z.input<typeof recurringPreviewSchema>;

export async function recurringPreview(input: z.output<typeof recurringPreviewSchema>, today: string): Promise<DocumentPreview> {
  const { contactId } = input;
  const company = await loadCompany();
  const dueDate = invoiceRecurrenceDueDate(input.nextDate, input.paymentTermDays, company.bundesland);
  if (!dueDate) throw new RecurringError(RECURRING_DUE_DATE_ERROR);
  const rechnungAm = await rechnungenZurVorlage({ ...input, priceMode: effectivePriceMode(input), format: "zugferd" }, company, today);
  const rechnung = await rechnungAm(input.nextDate);
  return documentPreview({
    ...rechnung,
    kind: "rechnung",
    number: texts(rechnung.language).draft.mark,
    dueDate,
    validUntil: null,
    // Zahlungskonto und Markenprofil des Kunden, wie sie der Entwurf beim Anlegen bekommt
    bankverbindungId: rechnung.paymentMethod === "lastschrift" ? null : await kontaktBankverbindung(db, contactId),
    letterheadProfileId: input.letterheadProfileId ?? (await kontaktMarkenprofil(db, contactId)),
    deliveryAddress: null,
    // Nur fürs Angebot (#4218)
    recurrence: null,
    minTermMonths: null,
    noticePeriod: null,
    lines: rechnung.lines.map((line) => ({ ...line, discount: null, kind: null, recurring: false })),
    discount: null,
    plan: [],
    variant: null,
    corrects: null,
    correctionBasis: null,
    currency: "EUR",
    design: {},
  });
}
