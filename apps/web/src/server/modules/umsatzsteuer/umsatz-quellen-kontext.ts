import type { TaxTreatment } from "@haben/core";
import { korrekturVorStart } from "../rechnungen/index.ts";
import type { vatFiguresContext } from "./vat-figures.ts";

/** Diese Steuerfälle zählen auch bei Ist mit der Rechnung. Den Meldezeitpunkt je Kennzahl bestimmt invoiceTaxReader().date. */
export const AUCH_BEI_IST_NACH_RECHNUNG = [
  "reverse_charge",
  "bauleistung_13b",
  "ig_lieferung",
  "drittland",
  "eu_sonstige",
] as const satisfies readonly TaxTreatment[];

/** Cache und Leser der Steuerdaten für einen Leseaufruf (`vatFiguresContext`) */
export type VatFiguresContext = ReturnType<typeof vatFiguresContext>;

/**
 * Versteuerungsart, die für diese Rechnung gilt; Zahlungen tragen die Rechnung als `invoiceId` statt `id`. Eine Korrektur zu
 * einer Rechnung vor dem Start (#2911) mindert auch bei Soll erst mit der Rückzahlung, wie im Journal (postingMode).
 */
export async function rechnungsModus(context: VatFiguresContext, invoice: Parameters<VatFiguresContext["taxes"]["companyMode"]>[0] & { invoiceId?: string }) {
  const ref = { ...invoice, id: invoice.id ?? invoice.invoiceId };
  return korrekturVorStart(await context.taxes.original(ref)) ? "ist" : context.taxes.companyMode(ref);
}
