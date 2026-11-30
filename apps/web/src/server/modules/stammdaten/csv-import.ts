import {
  ARTICLE_FIELDS,
  articleCandidates,
  articleStockKeys,
  CONTACT_FIELDS,
  contactCandidates,
  contactKeys,
  planRows,
  type ColumnMapping,
  type CsvTable,
  type ImportField,
  type PlannedRow,
  type RowCandidate,
} from "@haben/import";
import type { z } from "zod";
import type { Db, Tx } from "../../db/index.ts";
import { schema } from "../../db/index.ts";
import { articleInputSchema, insertArticle, updateImportedArticle } from "./articles.ts";
import type { Article, ArticleInput, articlePatchSchema } from "./articles.ts";
import { listUnits } from "./units.ts";
import { type ContactInput, contactSchema, insertContact } from "./contacts.ts";

/*
 * CSV-Import von Kontakten und Artikeln (docs/csv-import.md): Die Zeilen liest und prüft @haben/import, hier kommen die
 * Regeln der Formulare (contactSchema, articleInputSchema) und die Dubletten gegen den Bestand dazu. Angelegt wird über
 * dieselben Funktionen wie im Formular, in der Transaktion des Aufrufers.
 */

/** Meldungen eines Schemas mit dem Namen des Felds davor, wie in der Vorschau je Zeile */
function schemaErrors(error: z.ZodError, fields: readonly ImportField[]): string[] {
  return error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const label = fields.find((f) => f.key === key)?.label ?? (key === "name" ? "Name" : key);
    return label ? `${label}: ${issue.message}` : issue.message;
  });
}

/** Das Ergebnis des Schemas an die Zeile hängen: entweder der geprüfte Wert oder die Meldungen */
export function validated<R extends RowCandidate<unknown>, U>(
  row: R,
  check: (value: NonNullable<R["value"]>) => z.ZodSafeParseResult<U>,
  fields: readonly ImportField[],
): Omit<R, "value"> & { value: U | null } {
  if (!row.value) return { ...row, value: null };
  const result = check(row.value as NonNullable<R["value"]>);
  return result.success ? { ...row, value: result.data } : { ...row, value: null, errors: [...row.errors, ...schemaErrors(result.error, fields)] };
}

/** Alle Kontakte, auch archivierte: ein archivierter Kunde soll nicht als neuer wieder auftauchen */
async function contactKeysInStock(q: Db | Tx) {
  const rows = await q
    .select({
      kundennummer: schema.contacts.kundennummer,
      lieferantennummer: schema.contacts.lieferantennummer,
      name: schema.contacts.name,
      email: schema.contacts.email,
      ustId: schema.contacts.ustId,
      debitorNr: schema.contacts.debitorNr,
      kreditorNr: schema.contacts.kreditorNr,
    })
    .from(schema.contacts);
  return rows.flatMap(contactKeys);
}

export async function planContactImport(q: Db | Tx, table: CsvTable, mapping: ColumnMapping): Promise<PlannedRow<z.output<typeof contactSchema>>[]> {
  const candidates = contactCandidates(table, mapping).map((row) =>
    validated(row, (c) => contactSchema.safeParse({ ...c, defaultFormat: null, language: "de" }), CONTACT_FIELDS),
  );
  return planRows(candidates, await contactKeysInStock(q));
}

/**
 * Erst die Kontakte mit eigener Kundennummer, dann die ohne: Die automatische Vergabe überspringt nur Nummern, die
 * schon in der Tabelle stehen, und nähme sonst eine Nummer, die weiter unten in der Datei steht.
 */
export async function insertImportedContacts(tx: Tx, contacts: readonly ContactInput[]): Promise<number> {
  const own = contacts.filter((c) => c.kundennummer.trim());
  const numberless = contacts.filter((c) => !c.kundennummer.trim());
  for (const contact of [...own, ...numberless]) await insertContact(tx, contact);
  return contacts.length;
}

async function articlesInStock(q: Db | Tx) {
  const rows = await q.select().from(schema.articles);
  return rows;
}

async function articleKeysInStock(q: Db | Tx) {
  const rows = await articlesInStock(q);
  return rows.flatMap(articleStockKeys);
}

export async function planArticleImport(q: Db | Tx, table: CsvTable, mapping: ColumnMapping): Promise<PlannedRow<z.output<typeof articleInputSchema>>[]> {
  const units = (await listUnits(q)).filter((unit) => !unit.archivedAt).map((unit) => unit.label);
  const candidates = articleCandidates(table, mapping, units).map((row) => validated(row, (a) => articleInputSchema.safeParse(a), ARTICLE_FIELDS));
  return planRows(candidates, await articleKeysInStock(q));
}

export async function insertImportedArticles(tx: Tx, articles: readonly ArticleInput[]): Promise<number> {
  for (const article of articles) await insertArticle(tx, article);
  return articles.length;
}

export type ArticleImportRow =
  | PlannedRow<z.output<typeof articleInputSchema>>
  | {
      line: number;
      title: string;
      status: "geaendert";
      value: { id: string; input: z.input<typeof articlePatchSchema> };
      message: string;
    }
  | { line: number; title: string; status: "unveraendert"; value: null; message: null };

/** Nur zugeordnete CSV-Spalten dürfen einen vorhandenen Artikel ändern; leere Vorgaben des Parsers bleiben sonst außen vor. */
function articleUpdateInput(input: z.output<typeof articleInputSchema>, mapping: ColumnMapping): z.input<typeof articlePatchSchema> {
  const mapped = (field: string) => mapping[field] !== null && mapping[field] !== undefined;
  return {
    description: input.description,
    ...(mapped("detail") ? { detail: input.detail } : {}),
    ...(mapped("unit") ? { unit: input.unit } : {}),
    ...(mapped("netPrice") || mapped("grossPrice") ? { unitPrice: input.unitPrice, priceIncludesTax: input.priceIncludesTax } : {}),
    taxRate: input.taxRate,
    ...(mapped("note") ? { note: input.note } : {}),
  };
}

function changedArticleFields(input: z.output<typeof articlePatchSchema>, article: Article): string[] {
  return [
    input.description !== undefined && input.description !== article.description && "Bezeichnung",
    input.detail !== undefined && input.detail !== article.detail && "Beschreibung",
    input.unit !== undefined && input.unit !== article.unit && "Einheit",
    input.unitPrice !== undefined &&
      input.unitPrice !== article.unitPrice &&
      (input.priceIncludesTax === article.priceIncludesTax ? "Preis" : "Preisart und Preis"),
    input.taxRate !== undefined && input.taxRate !== article.taxRate && "Steuersatz",
    input.priceIncludesTax !== undefined && input.priceIncludesTax !== article.priceIncludesTax && input.unitPrice === article.unitPrice && "Preisart",
    input.note !== undefined && input.note !== article.note && "Notiz",
  ].filter((field): field is string => Boolean(field));
}

/** Die Nummer bleibt auch bei anderen Feldfehlern für die Duplikatprüfung verfügbar. */
function importedArticleNumber(row: Pick<RowCandidate<unknown>, "keys">): string {
  return (
    row.keys
      .find((key) => key.label === "Artikelnummer")
      ?.value.trim()
      .toLowerCase() ?? ""
  );
}

/**
 * Im Aktualisieren-Modus ist allein die Artikelnummer die Zuordnung. Nummernlose Zeilen folgen weiter der bisherigen
 * Dublettenregel über die Bezeichnung; doppelte Nummern in einer Datei bleiben ohne Seiteneffekt fehlerhaft.
 */
export async function planArticleUpdateImport(q: Db | Tx, table: CsvTable, mapping: ColumnMapping): Promise<ArticleImportRow[]> {
  const units = (await listUnits(q)).filter((unit) => !unit.archivedAt).map((unit) => unit.label);
  const candidates = articleCandidates(table, mapping, units).map((row) => validated(row, (a) => articleInputSchema.safeParse(a), ARTICLE_FIELDS));
  const duplicates = new Set<string>();
  const seen = new Set<string>();
  for (const row of candidates) {
    const number = importedArticleNumber(row);
    if (number && (seen.has(number) || !seen.add(number))) duplicates.add(number);
  }
  const stock = await articlesInStock(q);
  const byNumber = new Map<string, Article[]>();
  for (const article of stock) {
    const number = article.number.trim().toLowerCase();
    if (number) byNumber.set(number, [...(byNumber.get(number) ?? []), article]);
  }
  const numbered: ArticleImportRow[] = [];
  const numberless = [] as typeof candidates;
  for (const row of candidates) {
    const number = importedArticleNumber(row);
    if (!number) {
      numberless.push(row);
      continue;
    }
    if (row.errors.length || row.value === null) {
      numbered.push({ line: row.line, title: row.title, status: "fehler", value: null, message: row.errors.join("; ") });
    } else if (duplicates.has(number)) {
      numbered.push({
        line: row.line,
        title: row.title,
        status: "fehler",
        value: null,
        message: `Artikelnummer ${row.value.number} steht mehrfach in der Datei`,
      });
    } else {
      const matches = byNumber.get(number) ?? [];
      if (matches.length > 1) {
        numbered.push({
          line: row.line,
          title: row.title,
          status: "fehler",
          value: null,
          message: `Artikelnummer ${row.value.number} ist nicht eindeutig`,
        });
      } else if (matches.length === 0) {
        numbered.push({ line: row.line, title: row.title, status: "neu", value: row.value, message: null });
      } else {
        const update = articleUpdateInput(row.value, mapping);
        const changed = changedArticleFields(update, matches[0]!);
        numbered.push(
          changed.length
            ? {
                line: row.line,
                title: row.title,
                status: "geaendert",
                value: { id: matches[0]!.id, input: update },
                message: `Ändert: ${changed.join(", ")}`,
              }
            : { line: row.line, title: row.title, status: "unveraendert", value: null, message: null },
        );
      }
    }
  }
  return [...numbered, ...planRows(numberless, stock.flatMap(articleStockKeys))].sort((a, b) => a.line - b.line);
}

export async function applyArticleUpdateImport(tx: Tx, rows: readonly ArticleImportRow[]): Promise<{ created: number; updated: number }> {
  const created = await insertImportedArticles(
    tx,
    rows.flatMap((row) => (row.status === "neu" ? [row.value] : [])),
  );
  const changed = rows.filter((row) => row.status === "geaendert");
  for (const row of changed) await updateImportedArticle(tx, row.value.id, row.value.input);
  return { created, updated: changed.length };
}
