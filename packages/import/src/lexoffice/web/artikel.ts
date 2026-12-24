import type { LexArticle } from "../types.ts";
import type { WebArticle } from "./schema.ts";

/** Artikel der Web-Oberfläche in der Form der Public API; danach bildet mapLexArticle ihn ab wie beim Abruf */
export function webArticle(a: WebArticle): LexArticle {
  return {
    id: a.id,
    title: a.title,
    description: a.description,
    type: a.type,
    articleNumber: a.materialNumber,
    note: a.note,
    unitName: a.unit?.title,
    archived: a.archived,
    price: { netPrice: a.netPrice, grossPrice: a.grossPrice, leadingPrice: a.leadingPrice, taxRate: a.taxRate?.percent },
  };
}
