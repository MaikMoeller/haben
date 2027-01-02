import { keepLayout } from "@haben/core";
import { referenzWerte } from "../lib/referenzen.ts";
import type { RecurringPreviewInput } from "../server/modules/rechnungen/index.ts";
import type { RecurringValues } from "./RecurringForm.tsx";
import type { ParsedLine } from "./RecurringLines.tsx";

/**
 * Eingabe der Vorschau aus dem Stand der Vorlage (#3829). Nur was auf dem Blatt steht: Name, Ablauf und Kostenstellen
 * setzen es nicht neu. Unvollständige Positionen fallen wie im Rechnungseditor weg, ihre Gliederung geht an die Nachbarn
 */
export function recurringPreviewInput(values: RecurringValues, parsed: readonly ParsedLine[]): RecurringPreviewInput {
  return {
    contactId: values.contactId || null,
    contactPersonId: values.contactPersonId,
    letterheadProfileId: values.letterheadProfileId,
    paymentTermDays: values.paymentTermDays,
    paymentMethod: values.paymentMethod,
    recurrence: values.recurrence,
    nextDate: values.nextDate,
    anchorDay: values.anchorDay,
    servicePeriod: values.servicePeriod,
    intro: values.intro,
    note: values.note,
    propertyRetention: values.propertyRetention,
    ...referenzWerte(values),
    groupedNumbering: values.groupedNumbering,
    taxTreatment: values.taxTreatment,
    taxDetails: values.taxDetails,
    exemptionReason: values.exemptionReason,
    priceMode: values.priceMode,
    lines: keepLayout(parsed, (line) => line.valid, values.groupedNumbering).map((line) => ({
      description: line.description,
      detail: line.detail,
      itemNumber: line.itemNumber,
      quantity: line.quantity,
      unit: line.unit,
      unitPrice: line.unitPrice,
      taxRate: line.taxRate,
      arbeitskosten: line.arbeitskosten,
      heading: line.heading,
      textAfter: line.textAfter,
      subtotalAfter: line.subtotalAfter,
      hidePrice: line.hidePrice,
    })),
  };
}
