import { ITEM_NUMBER_MAX, LINE_DETAIL_MAX } from "@haben/core";
import { parseImportAmount, parseImportTaxRate, parseImportUnit } from "../csv-import/values.ts";
import { normalizeText } from "../text.ts";
import type { PapierkramExportArticleResult } from "./types.ts";
import type { WarenCsvRow } from "./csv.ts";

/*
 * Waren und Dienstleistungen aus dem Papierkram-Jahres-ZIP → Artikelstammdaten. Einheit über parseImportUnit;
 * „1“ und leere Einzelbezeichnung gelten als Stück (Papierkram setzt bei Waren oft „1“).
 */

const DESCRIPTION_MAX = 500;

function unitRaw(value: string): string {
  const trimmed = normalizeText(value);
  if (!trimmed || /^\d+$/.test(trimmed)) return "Stk.";
  return trimmed;
}

/*
 * Papierkram schreibt den USt.-Satz teils als Anteil („0.19“ statt „19“, Issue #3025). Der Anteil wird über die Ziffern in
 * Prozent umgerechnet (kein Float, 0.07 * 100 ergäbe 7.000000000000001). Ergibt er keinen der Sätze 0/7/19, bleibt der
 * Wert unverändert und parseImportTaxRate nennt ihn in der Ablehnung.
 */
function taxRateWithFractionAsPercent(raw: string): string {
  const fraction = /^0[.,](\d+)$/.exec(raw);
  if (!fraction) return raw;
  const percentDigits = fraction[1]!.replace(/0+$/, "").padEnd(2, "0");
  const percent = percentDigits.length > 2 ? "" : String(Number(percentDigits));
  return ["0", "7", "19"].includes(percent) ? percent : raw;
}

/** Eine CSV-Zeile → Artikel; ownUnits = Bezeichnungen eigener Einheiten in Haben */
export function mapPapierkramArticle(row: WarenCsvRow, ownUnits: readonly string[] = []): PapierkramExportArticleResult {
  const description = normalizeText(row.name);
  const label = [row.number, description].filter(Boolean).join(" · ") || "Artikel";
  const fail = (reason: string): PapierkramExportArticleResult => ({ ok: false, label, reason });
  if (!description) return fail("Bezeichnung fehlt");
  if (description.length > DESCRIPTION_MAX) return fail(`Bezeichnung länger als ${DESCRIPTION_MAX} Zeichen`);
  const number = normalizeText(row.number);
  if (number.length > ITEM_NUMBER_MAX) return fail(`Artikelnummer länger als ${ITEM_NUMBER_MAX} Zeichen`);
  const detail = normalizeText(row.detail);
  if (detail.length > LINE_DETAIL_MAX) return fail(`Beschreibung länger als ${LINE_DETAIL_MAX} Zeichen`);
  const unit = parseImportUnit(unitRaw(row.unit), ownUnits);
  if (!unit.ok) return fail(unit.error);
  const rate = parseImportTaxRate(taxRateWithFractionAsPercent(row.taxRate.trim() || "0"));
  if (!rate.ok) return fail(rate.error);
  const price = parseImportAmount(row.net, "Netto-Preis");
  if (!price.ok) return fail(price.error);
  if (price.value < 0) return fail("Netto-Preis negativ");
  return {
    ok: true,
    article: {
      number,
      description,
      detail,
      unit: unit.value,
      unitPrice: price.value,
      taxRate: rate.value,
      priceIncludesTax: false,
      note: "",
    },
  };
}

export function mapPapierkramArticles(rows: readonly WarenCsvRow[], ownUnits: readonly string[] = []): PapierkramExportArticleResult[] {
  return rows.map((row) => mapPapierkramArticle(row, ownUnits));
}
