// Artikel aus dem Katalog in eine Position des Editors übernehmen (use-invoice-editor-articles.ts, serien-artikel.ts)
import { convertArbeitsanteil, convertPrice, discountInput, formatDecimal, type Discount, type PriceMode } from "@haben/core";
import type { ArticleOption } from "../components/ArticleCombobox.tsx";
import { articleTexts, discountForQuantity, type LineState } from "./editor-lines.ts";
import { mitWertenAus } from "./pflichtfelder.ts";

export function articleDiscount(
  article: { priceIncludesTax: boolean; taxRate: number; discounts?: { contactId: string; discount: Discount }[] },
  contactId: string,
  quantity: string,
  mode: PriceMode | null,
): Pick<LineState, "discount" | "discountPerUnit"> {
  const discount = article.discounts?.find((d) => d.contactId === contactId)?.discount;
  if (discount?.kind !== "betrag") return { discount: discountInput(discount), discountPerUnit: undefined };
  const from = article.priceIncludesTax ? "brutto" : "netto";
  const discountPerUnit = convertPrice(discount.value, article.taxRate, from, mode ?? from);
  return { discountPerUnit, discount: discountForQuantity(quantity, discountPerUnit) };
}

/** Vorgabe des Artikels fürs Feld */
function articleArbeitsanteil({ arbeitsanteil, taxRate }: ArticleOption, from: PriceMode, to: PriceMode): string | null {
  const anteil = convertArbeitsanteil(arbeitsanteil, taxRate, from, to);
  return anteil && discountInput(anteil);
}

/** Beide Wege in den Katalog übernehmen die Werte nur beim Einfügen. Ohne Umsatzsteuer bleibt die Preisart des Artikels. */
export function lineWithArticle(
  line: LineState,
  article: ArticleOption,
  contactId: string,
  language: "de" | "en",
  mode: PriceMode | null,
  fixedRate: LineState["taxRate"] | null,
): LineState {
  const { description, detail } = articleTexts(article, language);
  const taxRate = article.taxRate as LineState["taxRate"];
  const from = article.priceIncludesTax ? "brutto" : "netto";
  return {
    ...line,
    description,
    detail: mitWertenAus(line.detail, detail || line.detail, article.requiredFields),
    itemNumber: article.number,
    unit: article.unit,
    unitPrice: formatDecimal(convertPrice(article.unitPrice, line.kaution ? 0 : article.taxRate, from, mode ?? from)),
    taxRate: fixedRate ?? taxRate,
    regularTaxRate: fixedRate === null ? undefined : taxRate,
    arbeitskosten: article.arbeitskosten,
    arbeitsanteil: articleArbeitsanteil(article, from, mode ?? from),
    imageSha256: article.imageSha256 ?? null,
    hideImage: false,
    ...articleDiscount(article, contactId, line.quantity, mode),
  };
}

/** In der einzigen leeren Position bleiben Gliederung und Kostenstellen erhalten. Bei eigenen Eingaben kommt der Artikel dahinter. */
export function insertCatalogLine(lines: LineState[], line: LineState): LineState[] {
  const first = lines[0];
  if (lines.length !== 1 || !first) return [...lines, line];
  const hasText = [first.description, first.detail, first.itemNumber, first.unitPrice, first.discount].some((value) => value.trim());
  if (hasText || first.quantity !== "1" || first.arbeitskosten || first.kind) return [...lines, line];
  const { heading, textAfter, subtotalAfter, hidePrice, kost1Id, kost2Id, ownAccountId } = first;
  return [
    {
      ...line,
      heading,
      textAfter,
      subtotalAfter,
      hidePrice,
      ...(kost1Id === undefined ? {} : { kost1Id }),
      ...(kost2Id === undefined ? {} : { kost2Id }),
      ...(ownAccountId === undefined ? {} : { ownAccountId }),
    },
  ];
}
