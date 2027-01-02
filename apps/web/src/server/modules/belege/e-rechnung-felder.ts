import { CUSTOM_RATE_MAX, rundungsProblem, taxesMitRundung } from "@haben/core";
import type { IncomingInvoice } from "@haben/dokumente";
import { positionenAusRechnungszeilen, type Rechnungszeile } from "./e-rechnung-zeilen.ts";
import type { ExtractedFields } from "./extraction.ts";
import { belegbetrag, satzHinweise, satzZuHochHinweis } from "./steuersatz-lesen.ts";

/*
 * Die Felder einer E-Rechnung (ZUGFeRD/XRechnung) als ExtractedFields, aus documents.ts hierher gezogen: derselbe Weg
 * wie bei der KI-Auslesung. Die Rechnungszeilen (BG-25) werden dabei zu Positionen, wenn sie zu den Beträgen je Satz
 * passen (#1975).
 */

/**
 * Längste Angaben, wie in der Maske (beleg-schema.ts) und der KI-Auslesung. EN 16931 kennt keine Höchstlänge; ungekürzt
 * ließe sich der Beleg nicht mehr speichern, und jede Liste schickte den ganzen Text mit.
 */
const LAENGEN = { Lieferant: 200, "USt-IdNr.": 20, Rechnungsnummer: 100, Währung: 10 } as const;

/** Name, Nummern und Währung in den Längen der Maske; `gekuerzt` nennt die Felder, die zu lang waren */
function kopfangaben({ seller, number, currency }: IncomingInvoice) {
  const angaben = { Lieferant: seller.name, "USt-IdNr.": seller.vatId ?? "", Rechnungsnummer: number, Währung: currency };
  const felder = Object.keys(LAENGEN) as (keyof typeof LAENGEN)[];
  const kurz = (feld: keyof typeof LAENGEN) => angaben[feld].slice(0, LAENGEN[feld]);
  return {
    supplierName: kurz("Lieferant"),
    supplierUstId: kurz("USt-IdNr."),
    invoiceNumber: kurz("Rechnungsnummer"),
    currency: kurz("Währung"),
    gekuerzt: felder.filter((feld) => angaben[feld].length > LAENGEN[feld]),
  };
}

/**
 * Beträge je Satz, Positionen und Gesamtbetrag mit dem Rundungsbetrag (BT-114, #4610): zu zahlen und zu buchen ist
 * BT-112 + BT-114. In den Positionen trägt ihn die größte Zeile des Satzes; eine eigene Minuszeile ließe sich nicht buchen.
 */
function mitRundungsbetrag(
  { gross, rounding }: IncomingInvoice,
  amounts: ExtractedFields["amounts"],
  positionen: Rechnungszeile[] | undefined,
  warnings: string[],
) {
  const problem = rundungsProblem(rounding);
  if (problem) warnings.push(`Bitte mit dem Original vergleichen: ${problem}.`);
  if (problem || rounding === 0) return { amounts, positionen, statedGross: gross };
  const mit = taxesMitRundung(
    amounts.map((a) => ({ rate: a.taxRate, base: a.net, tax: a.tax })),
    rounding,
  ).map((t) => ({ taxRate: t.rate, net: t.base, tax: t.tax }));
  const satz = mit.find((a, i) => a.net !== amounts[i]!.net)?.taxRate;
  const groesste = (positionen ?? []).filter((p) => p.taxRate === satz).sort((a, b) => Math.abs(b.net) - Math.abs(a.net))[0];
  return { amounts: mit, positionen: positionen?.map((p) => (p === groesste ? { ...p, net: p.net + rounding } : p)), statedGross: gross + rounding };
}

/**
 * Felder aus einer E-Rechnung. Ein eigener Satz bis 25 % (#696), etwa 7,8 % eines Land- oder Forstwirts, wird
 * übernommen; die Bestätigung nach § 24 UStG gibt erst der Nutzer, ein Hinweis nennt sie. Ein Satz über 25 % wird zum
 * Hinweis statt zu einem Betrag.
 */
export function fieldsFromEInvoice(invoice: IncomingInvoice): ExtractedFields {
  const { gekuerzt, ...kopf } = kopfangaben(invoice);
  const { currency } = kopf;
  const warnings = gekuerzt.length > 0 ? [`Zu lang und gekürzt: ${gekuerzt.join(", ")}. Bitte mit dem Original vergleichen`] : [];
  const amounts = invoice.taxes.flatMap((t) => {
    if (!Number.isInteger(t.rate) || t.rate < 0 || t.rate > CUSTOM_RATE_MAX) {
      warnings.push(satzZuHochHinweis(t.rate, { net: t.base, tax: t.tax }, belegbetrag(currency)));
      return [];
    }
    return [{ taxRate: t.rate, net: t.base, tax: t.tax }];
  });
  const leistung = invoice.serviceTo ?? invoice.serviceFrom ?? invoice.issueDate;
  warnings.push(...satzHinweise(amounts, leistung, currency, { ustId: kopf.supplierUstId, land: invoice.seller.country }));
  if (currency !== "EUR") warnings.push(`Währung ${currency}: bitte den Umrechnungskurs eintragen`);
  // Rechnungszeilen (BG-25) als Positionen (#1975), wenn sie zu den Beträgen je Satz passen; sonst eine je Steuersatz
  const zeilen = positionenAusRechnungszeilen(invoice.lines, amounts, warnings);
  const betraege = mitRundungsbetrag(invoice, amounts, zeilen, warnings);
  return {
    ...kopf,
    documentDate: invoice.issueDate,
    dueDate: invoice.dueDate ?? null,
    // BT-73/BT-74 der E-Rechnung: der Leistungszeitraum ist die beste Vorbelegung, die ein Beleg mitbringt (#693)
    serviceFrom: invoice.serviceFrom ?? null,
    serviceTo: invoice.serviceTo ?? null,
    category: "sonstiges",
    amounts: betraege.amounts,
    ...(betraege.positionen ? { positionen: betraege.positionen } : {}),
    // BT-112 + BT-114, der Gesamtbetrag mit Umsatzsteuer und Rundung, in der Währung der Rechnung (#1975)
    statedGross: betraege.statedGross,
    warnings,
  };
}

/** Ein Betrag je Steuersatz (eindeutiger Index): z. B. 0 % „Z“ und „E“ einer E-Rechnung zusammen */
export function amountsByRate(amounts: ExtractedFields["amounts"]): ExtractedFields["amounts"] {
  const byRate = new Map<number, ExtractedFields["amounts"][number]>();
  for (const a of amounts) {
    const seen = byRate.get(a.taxRate);
    byRate.set(a.taxRate, seen ? { ...seen, net: seen.net + a.net, tax: seen.tax + a.tax } : { ...a });
  }
  return [...byRate.values()];
}
