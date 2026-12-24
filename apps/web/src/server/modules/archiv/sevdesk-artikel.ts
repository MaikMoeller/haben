import { mapSevPart, SevdeskApiError, type SevdeskClient, type SevPart, type SevUnitOption, type SevUnity } from "@haben/import";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { listUnits } from "../stammdaten/index.ts";
import { storeSourceArticle } from "./umzug-artikel.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

/* Artikel aus sevDesk (GET /Part) in den Artikelkatalog (#472); wie gespeichert wird, steht in umzug-artikel.ts */

function isFatal(error: unknown, signal: AbortSignal): boolean {
  if (error instanceof SevdeskApiError && (error.status === 401 || error.status === 403)) return true;
  return signal.aborted || (error instanceof Error && error.name === "AbortError");
}

/** Eigene, nicht archivierte Einheiten mit ihrem UN/ECE-Code; die festen kennt resolveSevUnity selbst */
async function ownUnits(): Promise<SevUnitOption[]> {
  return (await listUnits()).filter((u) => !u.archivedAt).map((u) => ({ label: u.label, code: u.code }));
}

export async function importSevdeskArticles(actor: string, client: SevdeskClient, progress: LexofficeImportProgress, signal: AbortSignal): Promise<void> {
  const parts: SevPart[] = [];
  const unities = new Map<string, SevUnity>();
  try {
    for await (const raw of client.parts()) parts.push(raw);
    if (parts.length === 0) return;
    for await (const unity of client.unities()) unities.set(String(unity.id), unity);
  } catch (error) {
    if (isFatal(error, signal)) throw error;
    // Artikel sind Stammdaten: Ein Fehler darf den Abruf der Belege nicht verhindern
    progress.failed.push({ lexofficeId: "part", number: "Artikel", message: progressMessage(error) });
    return;
  }
  const stats = progress.sevdeskArticles ?? { imported: 0, linked: 0, known: 0 };
  progress.sevdeskArticles = stats;
  const done = new Set((await db.select({ id: schema.articles.sevdeskId }).from(schema.articles)).flatMap((r) => (r.id ? [r.id] : [])));
  const own = await ownUnits();
  const ignored = new Map<string, number>();
  for (const raw of parts) {
    // Das Speichern ruft die API nicht auf; ohne diese Prüfung liefe die Schleife nach „Abbrechen“ bis zum Ende
    signal.throwIfAborted();
    const id = String(raw.id);
    if (done.has(id)) {
      stats.known += 1;
      continue;
    }
    const label = [raw.partNumber, raw.name].filter(Boolean).join(" · ") || `Artikel ${id}`;
    const mapped = mapSevPart(raw, raw.unity?.id == null ? undefined : unities.get(String(raw.unity.id)), own);
    if (!mapped.ok) {
      progress.failed.push({ lexofficeId: `part/${id}`, number: label, message: `Artikel nicht übernommen: ${mapped.reason}` });
      continue;
    }
    try {
      const { sevdeskId, ...article } = mapped.article;
      const result = await storeSourceArticle(actor, "sevdeskId", sevdeskId, article);
      if (result === "known") stats.known += 1;
      else stats[result === "created" ? "imported" : "linked"] += 1;
      if (result === "created") for (const field of mapped.ignored) ignored.set(field, (ignored.get(field) ?? 0) + 1);
    } catch (error) {
      if (isFatal(error, signal)) throw error;
      progress.failed.push({ lexofficeId: `part/${id}`, number: label, message: `Artikel nicht übernommen: ${progressMessage(error)}` });
    }
  }
  for (const [field, count] of ignored) {
    progress.failed.push({
      lexofficeId: `part/ohne-feld/${field}`,
      number: "Artikel",
      message: `${field} bei ${count === 1 ? "1 Artikel" : `${count} Artikeln`} nicht übernommen; Haben hat dafür kein Feld`,
    });
  }
}
