import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { type ArticleInput, insertArticle } from "../stammdaten/index.ts";

/*
 * Artikel aus einem Umzug in den Artikelkatalog (#472, #1910). Angelegt wird wie beim CSV-Import über insertArticle,
 * danach bekommt der Artikel die ID der Quelle. Ein neuer Abruf überspringt jeden Artikel mit bekannter ID und überschreibt
 * nichts, was in Haben geändert wurde. Ein vorhandener Artikel mit gleicher Nummer (ohne Nummer: gleicher Bezeichnung)
 * und ohne diese Herkunft wird verknüpft statt verdoppelt, wie ein Kontakt mit gleichem Namen.
 */

/** Spalte in `articles` mit der ID der Quelle */
export type ArticleSourceKey = "sevdeskId" | "lexofficeId";

export type SourceArticle = ArticleInput & { number: string; description: string; archived: boolean };

export type StoredArticle = "created" | "linked" | "known";

/** Vorhandener Artikel ohne diese Herkunft mit gleicher Nummer, ohne Nummer mit gleicher Bezeichnung */
async function sameArticle(tx: Tx, key: ArticleSourceKey, article: SourceArticle): Promise<string | null> {
  const match = article.number
    ? sql`lower(trim(${schema.articles.number})) = lower(${article.number})`
    : and(eq(schema.articles.number, ""), sql`lower(trim(${schema.articles.description})) = lower(${article.description})`);
  const [row] = await tx
    .select({ id: schema.articles.id })
    .from(schema.articles)
    .where(and(isNull(schema.articles[key]), match))
    .orderBy(asc(schema.articles.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/** "created" neu angelegt, "linked" mit vorhandenem verknüpft, "known" schon übernommen (gleichzeitiger Lauf) */
export async function storeSourceArticle(actor: string, key: ArticleSourceKey, externalId: string, article: SourceArticle): Promise<StoredArticle> {
  const origin = key === "sevdeskId" ? { sevdeskId: externalId } : { lexofficeId: externalId };
  return withActor(actor, async (tx) => {
    const [known] = await tx.select({ id: schema.articles.id }).from(schema.articles).where(eq(schema.articles[key], externalId));
    if (known) return "known";
    const same = await sameArticle(tx, key, article);
    if (same) {
      await tx.update(schema.articles).set(origin).where(eq(schema.articles.id, same));
      return "linked";
    }
    const { archived, ...input } = article;
    const row = await insertArticle(tx, input);
    await tx
      .update(schema.articles)
      .set({ ...origin, archivedAt: archived ? new Date() : null })
      .where(eq(schema.articles.id, row.id));
    return "created";
  });
}
