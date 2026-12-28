import { mapSevDocumentText, type SevDocumentText, type SevTextTemplate } from "@haben/import";
import { isNotNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { type Db, db, schema, type Tx } from "../../db/index.ts";
import { insertTextBlock, textBlockInputSchema } from "../stammdaten/index.ts";
import { latestList } from "./sevdesk-zusatzdaten.ts";
import { SevdeskError } from "./sevdesk-zugang.ts";

/*
 * Kopf- und Fußtexte aus sevDesk einzeln als Textbausteine übernehmen (#3775). Quelle ist die Liste der Textvorlagen im
 * Archiv, nicht die API: So geht es nach dem Abruf über den Token wie nach einer Sicherung aus der Web-Oberfläche. Die
 * Kennung aus sevDesk am Baustein verhindert, dass eine weitere Übernahme ihn verdoppelt oder überschreibt.
 */

interface SevdeskTextBlockRow extends SevDocumentText {
  /** vorhanden: schon übernommen, auch wenn in Haben geändert oder archiviert; ausgeschlossen: passt nicht in einen Baustein */
  status: "neu" | "vorhanden" | "ausgeschlossen";
  grund: string | null;
}

const FIELD_LABELS: Record<string, string> = { name: "Bezeichnung", text: "Text" };

/** Warum die Vorlage nicht in einen Textbaustein passt, nach denselben Regeln wie beim Anlegen von Hand */
function blockProblem({ name, kind, text }: SevDocumentText): string | null {
  // Zuerst der Text: Ohne ihn ist nichts zu übernehmen, gleich wie die Vorlage heißt
  if (!text) return "Text fehlt";
  const issue = textBlockInputSchema.safeParse({ name, kind, text }).error?.issues[0];
  if (!issue) return null;
  return issue.code === "too_big" ? `${FIELD_LABELS[String(issue.path[0])]} länger als ${issue.maximum} Zeichen` : issue.message;
}

async function plan(q: Db | Tx): Promise<SevdeskTextBlockRow[]> {
  const texts = (await latestList<SevTextTemplate>("TextTemplate", q)).flatMap((raw) => mapSevDocumentText(raw) ?? []);
  if (texts.length === 0) return [];
  const taken = await q.select({ sevdeskId: schema.textBlocks.sevdeskId }).from(schema.textBlocks).where(isNotNull(schema.textBlocks.sevdeskId));
  const known = new Set(taken.map((b) => b.sevdeskId));
  return texts.map((text) => {
    if (known.has(text.externalId)) return { ...text, status: "vorhanden", grund: null };
    const grund = blockProblem(text);
    return { ...text, status: grund ? "ausgeschlossen" : "neu", grund };
  });
}

/** Kopf- und Fußtexte des jüngsten Abrufs in der Reihenfolge von sevDesk; leer ohne Abruf */
export const previewSevdeskTextBlocks = (): Promise<SevdeskTextBlockRow[]> => plan(db);

/**
 * Legt die gewählten Kopf- und Fußtexte in einer Transaktion als Textbausteine an, keinen davon als Standard. Schon
 * übernommene überspringt es; was nicht im Archiv steht oder nicht passt, bricht alles ab.
 */
export async function takeOverSevdeskTextBlocks(actor: string, sevIds: readonly string[]): Promise<{ created: number }> {
  return withActor(actor, async (tx) => {
    // Zwei gleichzeitige Übernahmen sähen die Bausteine der anderen nicht
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.sevdesk-textbausteine'))`);
    const rows = new Map((await plan(tx)).map((row) => [row.externalId, row]));
    const chosen = [...new Set(sevIds)].map((id) => {
      const row = rows.get(id);
      if (!row) throw new SevdeskError(`Der Kopf- oder Fußtext ${id} aus sevDesk steht nicht im Archiv.`);
      if (row.grund) throw new SevdeskError(`„${row.name || id}“: ${row.grund}.`);
      return row;
    });
    const open = chosen.filter((row) => row.status === "neu");
    for (const { name, kind, text, externalId } of open) await insertTextBlock(tx, { name, kind, text }, { sevdeskId: externalId });
    return { created: open.length };
  });
}
