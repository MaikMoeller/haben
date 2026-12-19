import { and, eq, ne, sql } from "drizzle-orm";
import { inEinerVon, unaccentIlike } from "../../../lib/search.ts";
import { db, schema } from "../../db/index.ts";
import type { Fundstelle } from "../../../lib/volltext.ts";
import { freitexte, fundstelleSql, positionsFund, positionsText, textebeneAnfrage, textebeneFund, textebeneTrifft, volltextMuster } from "../../db/volltext.ts";

/*
 * Schnellsuche und Listen verbinden die Treffer der Trigramm-Indizes für Positionen und Freitexte mit denen
 * des tsvector-Index für PDF-Text über die IDs (`inEinerVon`).
 */

const invoices = schema.invoices;
const invoiceLines = schema.invoiceLines;
const quotes = schema.quotes;
const quoteLines = schema.quoteLines;

const texte = schema.fileTexts;
const archivDateien = schema.lexofficeVoucherFiles;

/** Beim Umzug nur das Original, keine Anhänge aus dem für die Steuerberatung gesperrten Archiv. */
const archivPdf = () => and(eq(archivDateien.voucherId, invoices.lexofficeVoucherId), eq(archivDateien.sha256, invoices.pdfSha256));
/** Beim Fremdsystem gehört die Textebene direkt zur festgeschriebenen Rechnung. */
const fremdPdf = () => and(eq(texte.invoiceId, invoices.id), eq(invoices.externalSource, schema.FREMDSYSTEM), eq(invoices.status, "final"));

/** Ids der Rechnungen, deren Einleitung, Hinweis, Lieferscheinnummer, Positionen oder übernommenes Original-PDF passen */
export function invoiceTextIds(pattern: string, query: string) {
  const anfrage = textebeneAnfrage(query);
  return [
    db
      .select({ id: invoices.id })
      .from(invoices)
      .where(unaccentIlike(freitexte(invoices.intro, invoices.note, invoices.despatchAdviceReference), pattern)),
    db
      .select({ id: invoiceLines.invoiceId })
      .from(invoiceLines)
      .where(unaccentIlike(positionsText(invoiceLines), pattern)),
    ...(anfrage === null
      ? []
      : [
          db
            .select({ id: invoices.id })
            .from(texte)
            .innerJoin(archivDateien, eq(archivDateien.id, texte.lexofficeVoucherFileId))
            .innerJoin(invoices, archivPdf())
            .where(textebeneTrifft(texte.text, anfrage)),
          db.select({ id: invoices.id }).from(texte).innerJoin(invoices, fremdPdf()).where(textebeneTrifft(texte.text, anfrage)),
        ]),
  ];
}

/** Wo eine Rechnung passt: erste passende Position, sonst Einleitung, Hinweis oder Lieferscheinnummer, sonst das Original-PDF */
export function invoiceFundstelle(query: string) {
  return (pattern: string) => {
    const position = db
      .select({ fund: positionsFund(invoiceLines) })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.invoiceId, invoices.id), unaccentIlike(positionsText(invoiceLines), pattern)))
      .orderBy(invoiceLines.position)
      .limit(1);
    const fund = fundstelleSql(pattern, position, [
      ["einleitung", invoices.intro],
      ["hinweis", invoices.note],
      ["lieferschein", invoices.despatchAdviceReference],
    ]);
    const anfrage = textebeneAnfrage(query);
    if (anfrage === null) return fund;
    const feld = { fund: textebeneFund(texte.text, query) };
    const passt = textebeneTrifft(texte.text, anfrage);
    const fremd = db.select(feld).from(texte).where(and(fremdPdf(), passt));
    const archiv = db
      .select(feld)
      .from(texte)
      .innerJoin(archivDateien, eq(archivDateien.id, texte.lexofficeVoucherFileId))
      .where(and(archivPdf(), passt))
      .limit(1);
    return sql<Fundstelle | null>`coalesce(${fund}, (${fremd}), (${archiv}))`;
  };
}

/** Ids der Angebote, deren Einleitung, Hinweis oder Positionen passen */
export function quoteTextIds(pattern: string) {
  return [
    db
      .select({ id: quotes.id })
      .from(quotes)
      .where(unaccentIlike(freitexte(quotes.intro, quotes.note), pattern)),
    db
      .select({ id: quoteLines.quoteId })
      .from(quoteLines)
      .where(unaccentIlike(positionsText(quoteLines), pattern)),
  ];
}

/** Wo ein Angebot passt: erste passende Position, sonst Einleitung oder Hinweis */
export function quoteFundstelle(pattern: string) {
  const position = db
    .select({ fund: positionsFund(quoteLines) })
    .from(quoteLines)
    .where(and(eq(quoteLines.quoteId, quotes.id), unaccentIlike(positionsText(quoteLines), pattern)))
    .orderBy(quoteLines.position)
    .limit(1);
  return fundstelleSql(pattern, position, [
    ["einleitung", quotes.intro],
    ["hinweis", quotes.note],
  ]);
}

/** Rechnungen, die nur über Positionen, Texte oder das übernommene Original-PDF passen, für die Rechnungsliste; Entwürfe nur mit `includeDrafts` */
export async function invoiceIdsByText(query: string, { includeDrafts }: { includeDrafts: boolean }): Promise<string[]> {
  const pattern = volltextMuster(query);
  if (pattern === null) return [];
  const rows = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(includeDrafts ? undefined : ne(invoices.status, "draft"), inEinerVon(invoices.id, invoiceTextIds(pattern, query))));
  return rows.map((row) => row.id);
}

/** Angebote, die über Positionen oder Texte passen, für die Angebotsliste */
export async function quoteIdsByText(query: string): Promise<string[]> {
  const pattern = volltextMuster(query);
  if (pattern === null) return [];
  const rows = await db
    .select({ id: quotes.id })
    .from(quotes)
    .where(inEinerVon(quotes.id, quoteTextIds(pattern)));
  return rows.map((row) => row.id);
}
