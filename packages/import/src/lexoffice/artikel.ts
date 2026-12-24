import { type Cents, ITEM_NUMBER_MAX, LINE_DETAIL_MAX, TAX_RATES, type TaxRate } from "@haben/core";
import { parseImportUnit } from "../csv-import/values.ts";
import { lexToBasisPoints, lexToCents } from "./map.ts";
import type { LexArticle } from "./types.ts";

/*
 * Artikel aus Lexware Office (GET /v1/articles) als Artikel von Haben (#1910), Felder nach
 * https://developers.lexware.io/docs/#articles-endpoint. Was Haben nicht abbilden kann, erfindet die Abbildung nicht:
 * Ein Artikel mit unbekannter Einheit oder anderem Steuersatz als 19, 7 oder 0 % bleibt mit Grund draußen.
 */

/** Längen wie im Formular (articleInputSchema): Bezeichnung und interne Notiz */
const DESCRIPTION_MAX = 500;
const NOTE_MAX = 1000;

export interface ImportedArticle {
  externalId: string;
  number: string;
  description: string;
  detail: string;
  unit: string;
  unitPrice: Cents;
  taxRate: TaxRate;
  priceIncludesTax: boolean;
  note: string;
  archived: boolean;
}

export type ImportedArticleResult = { ok: true; article: ImportedArticle } | { ok: false; reason: string };

const fail = (reason: string): ImportedArticleResult => ({ ok: false, reason });

/** ownUnits: Bezeichnungen der eigenen Einheiten von Haben (#748) */
export function mapLexArticle(raw: LexArticle, ownUnits: readonly string[] = []): ImportedArticleResult {
  const description = (raw.title ?? "").trim();
  if (!description) return fail("Bezeichnung fehlt");
  const number = (raw.articleNumber ?? "").trim();
  const detail = (raw.description ?? "").trim();
  const note = (raw.note ?? "").trim();
  if (number.length > ITEM_NUMBER_MAX) return fail(`Artikelnummer länger als ${ITEM_NUMBER_MAX} Zeichen`);
  if (description.length > DESCRIPTION_MAX) return fail(`Bezeichnung länger als ${DESCRIPTION_MAX} Zeichen`);
  if (detail.length > LINE_DETAIL_MAX) return fail(`Beschreibung länger als ${LINE_DETAIL_MAX} Zeichen`);
  if (note.length > NOTE_MAX) return fail(`Notiz länger als ${NOTE_MAX} Zeichen`);

  const priceIncludesTax = raw.price?.leadingPrice === "GROSS";
  const price = priceIncludesTax ? raw.price?.grossPrice : raw.price?.netPrice;
  const percent = raw.price?.taxRate;
  if (price == null || percent == null) return fail("Preis fehlt");
  const rate = lexToBasisPoints(percent);
  if (!(TAX_RATES as readonly number[]).includes(rate)) return fail(`Steuersatz ${percent} %; Haben kennt 19, 7 und 0 %`);

  const unit = parseImportUnit(raw.unitName ?? "", ownUnits);
  if (!unit.ok) {
    return fail(`Einheit „${raw.unitName?.trim()}“ gibt es in Haben nicht; unter Einstellungen › Stammdaten › Einheiten anlegen und erneut übernehmen`);
  }

  return {
    ok: true,
    article: {
      externalId: raw.id,
      number,
      description,
      detail,
      unit: unit.value,
      unitPrice: lexToCents(price),
      taxRate: rate as TaxRate,
      priceIncludesTax,
      note,
      archived: raw.archived === true,
    },
  };
}
