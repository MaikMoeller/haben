import { fillPlaceholders, invoiceServicePeriod, type ServicePeriodMode, type SkontoStufe, type UnitLabel } from "@haben/core";
import { referenzWerte } from "../../../lib/referenzen.ts";
import { lineLayout } from "./draft-line.ts";
import type { ReferenceColumns } from "./order-references.ts";
import type { RecurringInvoice } from "./recurring.ts";

/** Was die Rechnung aus der Vorlage übernimmt; in der Vorschau aus dem Formular, solange auch ohne Kunden (#3829) */
export type RechnungsVorlage = Pick<
  RecurringInvoice,
  | "contactPersonId"
  | "paymentTermDays"
  | "format"
  | "intro"
  | "note"
  | "propertyRetention"
  | "groupedNumbering"
  | keyof ReferenceColumns
  | "taxTreatment"
  | "exemptionReason"
  | "taxDetails"
  | "priceMode"
  | "paymentMethod"
  | "letterheadProfileId"
  | "lines"
  | "recurrence"
  | "servicePeriod"
> & { contactId: string | null };

/**
 * Rechnung zu einem Termin: Leistungszeitraum und Platzhalter aus der Vorlage. Sprache und Skonto kommen wie beim
 * Anlegen im Editor aus Kunde und Firmendaten, zum Zeitpunkt der Rechnung.
 */
export function invoiceForDate(
  recurring: RechnungsVorlage,
  date: string,
  language: "de" | "en" = "de",
  skonto: SkontoStufe[] = [],
  sepaMandateId: string | null = null,
) {
  const period = invoiceServicePeriod(date, recurring.recurrence, recurring.servicePeriod as ServicePeriodMode);
  const reference = period ?? { from: date, to: date };
  return {
    contactId: recurring.contactId,
    contactPersonId: recurring.contactPersonId,
    issueDate: date,
    serviceFrom: period?.from ?? null,
    serviceTo: period?.to ?? null,
    paymentTermDays: recurring.paymentTermDays,
    skonto,
    format: recurring.format,
    intro: fillPlaceholders(recurring.intro, reference),
    note: fillPlaceholders(recurring.note, reference),
    propertyRetention: recurring.propertyRetention,
    groupedNumbering: recurring.groupedNumbering,
    ...referenzWerte(recurring),
    taxTreatment: recurring.taxTreatment,
    exemptionReason: recurring.exemptionReason,
    taxDetails: recurring.taxDetails,
    priceMode: recurring.priceMode,
    language,
    paymentMethod: recurring.paymentMethod,
    sepaMandateId,
    // Ohne eigene Wahl das Markenprofil des Kunden (#245, markenprofilFuerEntwurf)
    ...(recurring.letterheadProfileId ? { letterheadProfileId: recurring.letterheadProfileId } : {}),
    lines: recurring.lines.map((line) => ({
      description: fillPlaceholders(line.description, reference),
      // Vorlagen von vor dem Feld haben keinen Text
      detail: fillPlaceholders(line.detail ?? "", reference),
      itemNumber: line.itemNumber ?? "",
      quantity: line.quantity,
      unit: line.unit as UnitLabel,
      unitPrice: line.unitPrice,
      taxRate: line.taxRate as 1900 | 700 | 0,
      // Vorlagen von vor den Feldern haben kein Kennzeichen und keinen Anteil
      arbeitskosten: line.arbeitskosten ?? false,
      arbeitsanteil: line.arbeitsanteil ?? null,
      kost1Id: line.kost1Id,
      kost2Id: line.kost2Id,
      ...lineLayout(line),
      heading: fillPlaceholders(line.heading ?? "", reference),
      textAfter: fillPlaceholders(line.textAfter ?? "", reference),
    })),
  };
}
