import { LexofficeApiError, type LexArticle, type LexofficeSource, mapLexArticle } from "@haben/import";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { listUnits } from "../stammdaten/index.ts";
import { storeSourceArticle } from "./umzug-artikel.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

/* Artikel aus Lexware Office (#1910, docs/lexoffice.md) in den Artikelkatalog, verknüpft über die ID aus Lexware */

function isFatal(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof LexofficeApiError && error.status === 401) return true;
  return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

/** Postgres speichert kein Nullbyte: Ein einziges in Text oder offenem Punkt ließe den Lauf auf „läuft“ stehen */
const withoutNul = (article: LexArticle): LexArticle =>
  JSON.parse(JSON.stringify(article, (_key, value: unknown) => (typeof value === "string" ? value.replaceAll("\u0000", "") : value)));

/** Bricht die Liste ab, bleiben die schon gelesenen Artikel; die Meldung steht bei den offenen Punkten */
async function listArticles(client: LexofficeSource, progress: LexofficeImportProgress, signal: AbortSignal): Promise<LexArticle[]> {
  const articles: LexArticle[] = [];
  try {
    for await (const article of client.articles()) articles.push(withoutNul(article));
  } catch (error) {
    if (isFatal(error, signal)) throw error;
    // Artikel sind Stammdaten: Ein Fehler darf den Abruf der Belege nicht verhindern
    progress.failed.push({ lexofficeId: "article", number: "Artikel", message: progressMessage(error) });
  }
  return articles;
}

export async function importLexofficeArticles(actor: string, client: LexofficeSource, progress: LexofficeImportProgress, signal: AbortSignal): Promise<void> {
  const articles = await listArticles(client, progress, signal);
  if (articles.length === 0) return;
  const stats = { imported: 0, linked: 0, known: 0 };
  progress.lexofficeArticles = stats;
  const done = new Set((await db.select({ id: schema.articles.lexofficeId }).from(schema.articles)).flatMap((r) => (r.id ? [r.id] : [])));
  const ownUnits = (await listUnits()).filter((u) => !u.archivedAt).map((u) => u.label);
  for (const raw of articles) {
    // Das Speichern ruft die API nicht auf; ohne diese Prüfung liefe die Schleife nach „Abbrechen“ bis zum Ende
    signal.throwIfAborted();
    if (done.has(raw.id)) {
      stats.known += 1;
      continue;
    }
    const label = [raw.articleNumber, raw.title].filter(Boolean).join(" · ") || `Artikel ${raw.id}`;
    const failed = (reason: string) =>
      progress.failed.push({ lexofficeId: `article/${raw.id}`, number: label, message: `Artikel nicht übernommen: ${reason}` });
    const mapped = mapLexArticle(raw, ownUnits);
    if (!mapped.ok) {
      failed(mapped.reason);
      continue;
    }
    try {
      const { externalId, ...article } = mapped.article;
      const result = await storeSourceArticle(actor, "lexofficeId", externalId, article);
      stats[result === "created" ? "imported" : result] += 1;
    } catch (error) {
      if (isFatal(error, signal)) throw error;
      failed(progressMessage(error));
    }
  }
}
