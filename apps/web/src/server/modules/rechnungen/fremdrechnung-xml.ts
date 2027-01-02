import { belegartWorte, TAX_TREATMENTS } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { formatDate } from "../../../lib/format.ts";
import { TREATMENTS_OF_CATEGORY } from "./fremdrechnung-kategorien.ts";
import { groupByRate } from "./fremdrechnung-steuer.ts";
import type { AdoptInput } from "./fremdrechnung-eingabe.ts";

/*
 * Der Abgleich zwischen der eingebetteten E-Rechnung und den bestätigten Angaben (#660): Das XML wird mit der Rechnung
 * archiviert und weitergegeben; weicht es von dem ab, was der Nutzer bestätigt hat, wird das Original nicht übernommen.
 * Eigene Datei, weil fremdrechnung.ts an der Zeilengrenze steht.
 */

/** Was an der eingebetteten E-Rechnung von den bestätigten Angaben abweicht, oder null */
export function xmlMismatch(invoice: IncomingInvoice, input: AdoptInput): string | null {
  const { wort, datum } = belegartWorte(input.art);
  if (invoice.number !== input.number) return `Nummer ${invoice.number} statt ${input.number}`;
  if (invoice.issueDate !== input.issueDate) return `${datum} ${formatDate(invoice.issueDate)} statt ${formatDate(input.issueDate)}`;
  if (invoice.taxes.some((tax) => tax.category === "O") && invoice.taxes.some((tax) => tax.category !== "O"))
    return `Kategorie O darf nach EN 16931 nicht mit anderen Steuerkategorien kombiniert werden (BR-O-11 bis BR-O-14); lass dir dafür eine eigene ${wort} ausstellen`;
  const given = groupByRate(input.taxes);
  const same = (x: { rate: number; net: number; tax: number }) => given.some((t) => t.rate === x.rate && t.net === x.net && t.tax === x.tax);
  const xmlTaxes = groupByRate(invoice.taxes.map((t) => ({ rate: t.rate, net: t.base, tax: t.tax })));
  if (xmlTaxes.length !== given.length || !xmlTaxes.every(same)) return "Netto oder Steuer je Steuersatz weichen ab";
  const category = invoice.taxes.map((t) => t.category).find((c) => !TREATMENTS_OF_CATEGORY[c]?.includes(input.taxTreatment));
  if (category !== undefined) return `Steuerkategorie ${category} statt ${TAX_TREATMENTS[input.taxTreatment].kurz}`;
  return null;
}
