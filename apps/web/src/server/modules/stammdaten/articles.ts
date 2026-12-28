import { UserError } from "../../errors.ts";
import {
  type Arbeitsanteil,
  arbeitsanteilColumns,
  arbeitsanteilProblem,
  arbeitsanteilSchema,
  arbeitskostenFelder,
  arbeitskostenTeil,
  type Discount,
  discountColumns,
  discountFromColumns,
  discountSchema,
  ITEM_NUMBER_MAX,
  LINE_DETAIL_MAX,
  UNIT_LABEL_MAX,
  inCents,
  inBasisPoints,
} from "@haben/core";
import { and, asc, eq, getTableColumns, gt, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { PFLICHTFELDER_MAX, pflichtfeldNameFehler } from "../../../lib/pflichtfelder.ts";
import { likePattern, unaccentIlike } from "../../../lib/search.ts";
import { withActor } from "../../db/actor.ts";
import { type Db, db, schema, type Tx } from "../../db/index.ts";
import { removeFiles, unusedFiles } from "../../datei-entfernen.ts";
import { type ArticleImageChange, checkArticleImage, storeArticleImage } from "./article-image.ts";
import { contactRoleProblem } from "./contacts.ts";
import { assertKnownUnit } from "./units.ts";

/** Artikel- und Leistungskatalog: Vorlagen für Positionen in Rechnungen und Angeboten */

export type Article = typeof schema.articles.$inferSelect;

export class ArticleError extends UserError {}

const requiredFields = z
  .array(z.string().trim())
  .max(PFLICHTFELDER_MAX, `Höchstens ${PFLICHTFELDER_MAX} Pflichtfelder`)
  .superRefine((namen, ctx) => {
    for (const [i, name] of namen.entries()) {
      const message = pflichtfeldNameFehler(name, namen.slice(0, i));
      if (message) ctx.addIssue({ code: "custom", message, path: [i] });
    }
  });

export const articleInputSchema = z.object({
  number: z.string().trim().max(ITEM_NUMBER_MAX).default(""),
  description: z.string().trim().min(1, "Bezeichnung fehlt").max(500),
  /** Text unter der Bezeichnung, mehrzeilig; geht beim Einfügen in den Text der Position */
  detail: z.string().trim().max(LINE_DETAIL_MAX).default(""),
  /** Texte für Belege auf Englisch (#2150); leer = die deutschen */
  descriptionEn: z.string().trim().max(500).default(""),
  detailEn: z.string().trim().max(LINE_DETAIL_MAX).default(""),
  /** Feste oder eigene Einheit (#748); ob es sie gibt, prüft assertKnownUnit beim Speichern */
  unit: z.string().trim().min(1, "Einheit fehlt").max(UNIT_LABEL_MAX),
  unitPrice: inCents(z.int()),
  taxRate: inBasisPoints(z.union([z.literal(1900), z.literal(700), z.literal(0)])),
  /** Preis inklusive Umsatzsteuer; beim Einfügen in eine Rechnung mit anderem Preismodus umgerechnet */
  priceIncludesTax: z.boolean().default(false),
  /** Vorgabe für die Position: Arbeits-, Maschinen- und Fahrtkosten (§ 35a EStG, #712) */
  arbeitskosten: z.boolean().default(false),
  /** Nur dieser Teil ist Arbeit (#3620), ein Betrag in der Preisart des Artikels; null = alles */
  arbeitsanteil: z.nullable(arbeitsanteilSchema).default(null),
  /** Namen der Pflichtfelder (#1142): Jede Rechnungsposition mit dem Artikel braucht dazu einen Wert (lib/pflichtfelder.ts) */
  requiredFields: requiredFields.default([]),
  note: z.string().trim().max(1000).default(""),
});

export type ArticleInput = z.input<typeof articleInputSchema>;

const articleFields = articleInputSchema.shape;
// Zod setzt Vorgaben auch bei optionalen Feldern ein. PATCH lässt ausgelassene Felder aus.
export const articlePatchSchema = articleInputSchema
  .extend({
    number: articleFields.number.unwrap(),
    detail: articleFields.detail.unwrap(),
    descriptionEn: articleFields.descriptionEn.unwrap(),
    detailEn: articleFields.detailEn.unwrap(),
    priceIncludesTax: articleFields.priceIncludesTax.unwrap(),
    arbeitskosten: articleFields.arbeitskosten.unwrap(),
    arbeitsanteil: articleFields.arbeitsanteil.unwrap(),
    requiredFields: articleFields.requiredFields.unwrap(),
    note: articleFields.note.unwrap(),
  })
  .partial()
  .strict();

/** Artikel nach Nummer und Bezeichnung */
export async function listArticles({ archived = false, q }: { archived?: boolean; q?: string } = {}): Promise<Article[]> {
  const articles = schema.articles;
  const pattern = q ? likePattern(q) : undefined;
  const search = pattern ? or(unaccentIlike(articles.number, pattern), unaccentIlike(articles.description, pattern)) : undefined;
  return db
    .select()
    .from(articles)
    .where(and(archived ? undefined : isNull(articles.archivedAt), search))
    .orderBy(asc(articles.number), asc(articles.description), asc(articles.id));
}

/** Aktive Artikel mit einer dieser Artikelnummern; leere Nummern zählen nicht. Eine Nummer kann an mehreren stehen */
export async function activeArticlesByNumber(q: Db | Tx, numbers: readonly string[]): Promise<Article[]> {
  const gesucht = [...new Set(numbers)].filter(Boolean);
  if (gesucht.length === 0) return [];
  return q
    .select()
    .from(schema.articles)
    .where(and(inArray(schema.articles.number, gesucht), isNull(schema.articles.archivedAt)))
    .orderBy(asc(schema.articles.createdAt), asc(schema.articles.id));
}

/** Am gespeicherten Stand: Über die REST-API ändert sich auch nur eines von beiden */
function checkRequiredFields(article: Article): Article {
  if (article.requiredFields.length > 0 && !article.number) {
    throw new ArticleError("Pflichtfelder brauchen eine Artikelnummer: An ihr erkennt Haben die Positionen mit dem Artikel.", { felder: ["number"] });
  }
  return article;
}

export async function getArticle(id: string): Promise<Article | null> {
  const [row] = await db.select().from(schema.articles).where(eq(schema.articles.id, id));
  return row ?? null;
}

export async function createArticle(
  actor: string,
  input: ArticleInput,
  discounts: CustomerDiscount[] = [],
  image?: Exclude<ArticleImageChange, null>,
): Promise<Article> {
  if (image) await checkArticleImage(image);
  return withActor(actor, async (tx) => {
    const row = await insertArticle(tx, input, await storeArticleImage(tx, image));
    if (discounts.length) await saveDiscounts(tx, row, discounts);
    return row;
  });
}

/**
 * Bisheriger Arbeitsanteil: Wechselt mit dem Preis die Preisart, bleibt ein Betrag derselbe Teil des Preises, auch wenn
 * sich der Steuersatz mit ändert. Bei gleicher Zahl bleibt auch er stehen, dann war nur die Preisart falsch.
 */
function bisherigerAnteil(values: z.output<typeof articlePatchSchema>, before: Article): Arbeitsanteil | null {
  const { arbeitsanteil } = arbeitskostenFelder(before);
  const { unitPrice = before.unitPrice, priceIncludesTax = before.priceIncludesTax } = values;
  if (arbeitsanteil?.kind !== "betrag" || unitPrice === before.unitPrice || priceIncludesTax === before.priceIncludesTax) return arbeitsanteil;
  const value = arbeitskostenTeil(Math.abs(unitPrice), { anteil: arbeitsanteil.value, summe: Math.abs(before.unitPrice) });
  // Ein Betrag von 0 ist kein Anteil; mit einem Cent meldet arbeitsanteilProblem einen Preis von 0
  return { kind: "betrag", value: Math.max(1, value) };
}

/** Spalten für Kennzeichen und Arbeitsanteil nach der Änderung. Der Anteil muss auch zu einem neuen Preis passen. */
function kostenColumns(values: z.output<typeof articlePatchSchema>, before?: Article) {
  const arbeitskosten = values.arbeitskosten ?? before?.arbeitskosten ?? false;
  // Das Kennzeichen abzuschalten nimmt den bisherigen Anteil mit
  const arbeitsanteil = values.arbeitsanteil === undefined && arbeitskosten && before ? bisherigerAnteil(values, before) : values.arbeitsanteil;
  const problem = arbeitsanteilProblem({ unitPrice: values.unitPrice ?? before?.unitPrice ?? 0, arbeitskosten, arbeitsanteil });
  if (problem) throw new ArticleError(`${problem}.`);
  return { arbeitskosten, ...arbeitsanteilColumns(arbeitsanteil) };
}

/** Bild eines Artikels (article-image.ts); fehlt = wie bisher */
type ImageColumn = { imageSha256?: string | null };

/** Legt einen Artikel in der laufenden Transaktion an; auch für den CSV-Import */
export async function insertArticle(tx: Tx, input: ArticleInput, image: ImageColumn = {}): Promise<Article> {
  const { arbeitsanteil, ...values } = articleInputSchema.parse(input);
  await assertKnownUnit(values.unit, tx);
  const [row] = await tx
    .insert(schema.articles)
    .values({ ...values, ...image, ...kostenColumns({ ...values, arbeitsanteil }) })
    .returning();
  return checkRequiredFields(row!);
}

async function writeArticle(actor: string, id: string, values: z.output<typeof articlePatchSchema>): Promise<Article | null> {
  return withActor(actor, (tx) => writeArticleInTransaction(tx, id, values));
}

async function writeArticleInTransaction(
  tx: Tx,
  id: string,
  { arbeitsanteil, ...values }: z.output<typeof articlePatchSchema> & ImageColumn,
  discounts?: CustomerDiscount[],
): Promise<Article | null> {
  if (values.unit !== undefined) await assertKnownUnit(values.unit, tx);
  const [before] = await tx.select().from(schema.articles).where(eq(schema.articles.id, id)).for("update");
  if (!before) return null;
  const [row] = await tx
    .update(schema.articles)
    .set({ ...values, ...kostenColumns({ ...values, arbeitsanteil }, before), updatedAt: new Date() })
    .where(eq(schema.articles.id, id))
    .returning();
  if (!row) throw new ArticleError("Artikel nicht gefunden.");
  checkRequiredFields(row);
  if (discounts) await saveDiscounts(tx, row, discounts);
  else if (values.unitPrice !== undefined) {
    // PATCH und CSV ändern keine Rabatte. Nach dem Sperren des Artikels die bisherigen Beträge prüfen.
    const [zuHoch] = await tx
      .select({ id: rabatte.id })
      .from(rabatte)
      .where(and(eq(rabatte.articleId, id), gt(rabatte.discountAmount, row.unitPrice)))
      .limit(1);
    if (zuHoch) throw new ArticleError("Ein Kundenrabatt ist höher als der neue Einzelpreis.");
  }
  return row;
}

export async function updateArticle(
  actor: string,
  id: string,
  input: ArticleInput,
  discounts?: CustomerDiscount[],
  image?: ArticleImageChange,
): Promise<Article> {
  if (image) await checkArticleImage(image);
  const { row, unused } = await withActor(actor, async (tx) => {
    const column = await storeArticleImage(tx, image);
    const [before] = await tx.select({ sha256: schema.articles.imageSha256 }).from(schema.articles).where(eq(schema.articles.id, id)).for("update");
    const row = await writeArticleInTransaction(tx, id, { ...articleInputSchema.parse(input), ...column }, discounts);
    if (!row) throw new ArticleError("Artikel nicht gefunden.");
    return { row, unused: before?.sha256 ? await unusedFiles(tx, [before.sha256]) : [] };
  });
  await removeFiles(unused);
  return row;
}

export async function patchArticle(actor: string, id: string, input: z.input<typeof articlePatchSchema>): Promise<Article | null> {
  const values = articlePatchSchema.parse(input);
  return Object.keys(values).length ? writeArticle(actor, id, values) : getArticle(id);
}

/** Aktualisiert nur die Felder, die der CSV-Artikelimport kennt, in dessen laufender Transaktion. */
export async function updateImportedArticle(tx: Tx, id: string, input: z.input<typeof articlePatchSchema>): Promise<Article> {
  const { arbeitskosten: _arbeitskosten, arbeitsanteil: _arbeitsanteil, ...values } = articlePatchSchema.parse(input);
  const row = await writeArticleInTransaction(tx, id, values);
  if (!row) throw new ArticleError("Artikel nicht gefunden.");
  return row;
}

/** Archivieren statt löschen: alte Rechnungen behalten ihre Texte ohnehin, der Katalog bleibt nachvollziehbar */
export async function setArticleArchived(actor: string, id: string, archived: boolean): Promise<void> {
  const [row] = await withActor(actor, (tx) =>
    tx
      .update(schema.articles)
      .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
      .where(eq(schema.articles.id, id))
      .returning({ id: schema.articles.id }),
  );
  if (!row) throw new ArticleError("Artikel nicht gefunden.");
}

export const customerDiscountsSchema = z.array(z.object({ contactId: z.uuid(), discount: discountSchema }));
type CustomerDiscount = { contactId: string; discount: Discount };

const rabatte = schema.articleDiscounts;

/** Nur der Katalog und die Belegeditoren brauchen die Rabatte. Die REST-API liefert weiterhin den Artikel allein. */
export async function listCatalogArticles(archived = false) {
  const contacts = schema.contacts;
  const [articles, rows] = await Promise.all([
    listArticles({ archived }),
    db
      .select({ ...getTableColumns(rabatte), name: contacts.name, archivedAt: contacts.archivedAt, isCustomer: contacts.isCustomer })
      .from(rabatte)
      .innerJoin(contacts, eq(contacts.id, rabatte.contactId)),
  ]);
  const byArticle = new Map<string, (CustomerDiscount & { inactiveName?: string })[]>();
  for (const row of rows) {
    const discounts = byArticle.get(row.articleId) ?? [];
    discounts.push({
      contactId: row.contactId,
      discount: discountFromColumns(row.discountPercent, row.discountAmount)!,
      ...(row.archivedAt || !row.isCustomer ? { inactiveName: row.name } : {}),
    });
    byArticle.set(row.articleId, discounts);
  }
  return articles.map((article) => ({ ...article, discounts: byArticle.get(article.id) ?? [] }));
}

export async function discountsForContact(contactId: string) {
  const { id, number, description, unit, priceIncludesTax, archivedAt } = schema.articles;
  const rows = await db
    .select({ id, number, description, unit, priceIncludesTax, archivedAt, discountPercent: rabatte.discountPercent, discountAmount: rabatte.discountAmount })
    .from(rabatte)
    .innerJoin(schema.articles, eq(id, rabatte.articleId))
    .where(eq(rabatte.contactId, contactId))
    .orderBy(asc(description), asc(id));
  return rows.map(({ discountPercent, discountAmount, ...row }) => ({ ...row, discount: discountFromColumns(discountPercent, discountAmount)! }));
}

/** Beim Speichern ist der Artikel in derselben Transaktion geschrieben und damit gesperrt. Nur Änderungen ins Protokoll. */
async function saveDiscounts(tx: Tx, article: Article, input: CustomerDiscount[]) {
  const discounts = customerDiscountsSchema.parse(input);
  const rows = await tx.select().from(rabatte).where(eq(rabatte.articleId, article.id));
  const existing = new Map(rows.map((row) => [row.contactId, row]));
  const seen = new Set<string>();
  for (const { contactId, discount } of discounts) {
    if (seen.has(contactId)) throw new ArticleError("Jeder Kunde darf nur einmal einen Rabatt auf diesen Artikel bekommen.");
    seen.add(contactId);
    if (discount.value <= 0) throw new ArticleError("Der Rabatt muss positiv sein.");
    if (discount.kind === "betrag" && discount.value > article.unitPrice) throw new ArticleError("Der Rabatt ist höher als der Einzelpreis.");
    const old = existing.get(contactId);
    const values = discountColumns(discount);
    if (old && old.discountPercent === values.discountPercent && old.discountAmount === values.discountAmount) continue;
    const problem = await contactRoleProblem(tx, contactId, "kunde");
    if (problem) throw new ArticleError(problem);
    if (old) await tx.update(rabatte).set(values).where(eq(rabatte.id, old.id));
    else await tx.insert(rabatte).values({ ...values, articleId: article.id, contactId });
  }
  const removed = rows.filter((row) => !seen.has(row.contactId)).map((row) => row.id);
  if (removed.length) await tx.delete(rabatte).where(inArray(rabatte.id, removed));
}
