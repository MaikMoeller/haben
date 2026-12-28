import {
  type Discount,
  discountedLineAmount,
  groupNumber,
  lineAmount,
  lineDiscountAmount,
  lineSubtotals,
  positionNumbers,
  TAX_TREATMENTS,
  type TaxTreatment,
} from "@haben/core";
import { belegText } from "./format.ts";
import type { Texts } from "./i18n.ts";
import type { InvoiceDocumentLine } from "./types.ts";

/** Rabatt als Text: „10 %“ bzw. „49,00 €“ */
export const discountText = (discount: Discount, t: Texts) => (discount.kind === "prozent" ? t.percent(discount.value) : t.money(Math.abs(discount.value)));

/** „abzüglich 10 % Rabatt (1.444,00 €)“ unter der Bezeichnung; null ohne Positionsrabatt */
function lineDiscountText(line: InvoiceDocumentLine, t: Texts): string | null {
  if (!line.discount) return null;
  const amount = Math.abs(lineDiscountAmount(lineAmount(line.quantity, line.unitPrice), line.discount));
  return t.lineDiscount(discountText(line.discount, t), line.discount.kind === "prozent" ? t.money(amount) : null);
}

/** Betrag der Position, wie ihn die letzte Spalte zeigt: nach Positionsrabatt, bei Bruttopreisen brutto */
export const columnAmount = (line: InvoiceDocumentLine, gross: boolean) => (gross ? discountedLineAmount(line) : line.net);

/**
 * Nummer je Position auf dem Blatt und in der E-Rechnung: gegliedert nummeriert (#2259) 1, 2.1, 2.2, sonst die
 * gespeicherte Positionsnummer wie bisher
 */
export const lineNumbers = (
  lines: readonly Pick<InvoiceDocumentLine, "position" | "heading" | "subtotalAfter" | "deductionOf">[],
  grouped?: boolean,
): string[] => (grouped ? positionNumbers(lines, true) : lines.map((line) => String(line.position)));

/**
 * Überschrift über der Position; ohne Text fehlt das Feld, damit Belege ohne Gliederung dieselben Daten haben wie bisher.
 * Gegliedert steht die Nummer der Gruppe davor („2. Website“), so zeigt sie auch ein eigenes Layout nach Feldvertrag v1.
 */
export function headingField(line: Pick<InvoiceDocumentLine, "heading">, pos?: string): { heading?: string } {
  const heading = line.heading?.trim();
  if (!heading) return {};
  const group = pos ? groupNumber(pos) : null;
  return { heading: group ? `${group}. ${heading}` : heading };
}

/** Textzeile nach der Position (#1210), mit Auszeichnungen wie die Beschreibung; ohne Text fehlen die Felder wie bei der Überschrift */
export function textAfterFields(line: Pick<InvoiceDocumentLine, "textAfter">): Partial<ReturnType<typeof belegText<"textAfter">>> {
  return line.textAfter?.trim() ? belegText("textAfter", line.textAfter) : {};
}

/**
 * Positionen für die Vorlage von Rechnung, Angebot und Auftragsbestätigung. Ein ausgeblendeter Preis (#2084) lässt
 * Einzelpreis, Betrag und Rabatt leer wie auf dem Lieferschein, so blenden auch eigene Layouts ohne Änderung aus.
 * Einzelpreise sind keine Pflichtangabe: § 14 Abs. 4 Satz 1 UStG verlangt Menge und Art (Nr. 5) und das nach
 * Steuersätzen aufgeschlüsselte Entgelt (Nr. 7), ebenso Abschnitt 14.5 Abs. 15 und 18 UStAE. In der E-Rechnung
 * stehen die Positionen ohne Preis als Pauschale (eInvoiceLines in paketpositionen.ts); bei ZUGFeRD ist sie der führende
 * Teil (Abschnitt 14.4 Abs. 3 UStAE, BMF-Schreiben vom 15.10.2025), Überschrift und Zwischensumme sind ergänzende
 * Angaben im Bildteil (Abschnitt 14c.1 Abs. 4a UStAE).
 */
export function sheetLines<L extends InvoiceDocumentLine>(
  lines: L[],
  t: Texts,
  { gross, treatment, counts, grouped }: { gross: boolean; treatment: TaxTreatment; counts?: (line: L) => boolean; grouped?: boolean },
) {
  const subtotals = lineSubtotals(lines, (line) => columnAmount(line, gross), counts, grouped);
  const numbers = lineNumbers(lines, grouped);
  return lines.map((line, i) => {
    const subtotal = subtotals[i];
    return {
      ...headingField(line, numbers[i]),
      pos: numbers[i]!,
      itemNumber: line.itemNumber?.trim() ?? "",
      description: line.description,
      ...belegText("detail", line.detail),
      quantity: t.quantity(line.quantity, line.unit),
      unitPrice: line.hidePrice ? "" : t.money(line.unitPrice),
      rate: TAX_TREATMENTS[treatment].showsVat && !line.kaution ? t.rate(line.taxRate) : "–",
      net: line.hidePrice ? "" : t.money(columnAmount(line, gross)),
      discount: line.hidePrice ? null : lineDiscountText(line, t),
      ...textAfterFields(line),
      ...(subtotal === null || subtotal === undefined ? {} : { subtotal: { label: t.subtotal, value: t.money(subtotal) } }),
    };
  });
}
