import type { SevAsset } from "@haben/import";
import { desc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { SevdeskError } from "./sevdesk-zugang.ts";

/*
 * Gespeichertes Anlagenverzeichnis aus sevDesk (sevdesk_list_snapshots, #3629): Schritt 4 liest es, wenn kein API-Token
 * hinterlegt ist (sevdesk-anlagen.ts).
 */

/**
 * Jüngstes Verzeichnis mit dem Zeitpunkt, zu dem es in sevDesk galt: bei einer Sicherung deren Erstellung, sonst der Abruf.
 * Eine später hochgeladene ältere Sicherung verdrängt also keinen neueren Stand. Eine unveränderte Liste speichert Haben
 * nicht noch einmal (saveList), deshalb gilt für einen Lauf ohne eigene die, die es bei seinem Start schon gab. Der Lauf mit
 * eigener Liste zählt immer mit: Sein Fortschritt nennt sie erst kurz nach dem Speichern.
 */
export async function storedSevdeskAssets(): Promise<{ list: SevAsset[]; stand: string }> {
  const [row] = await db.execute<{ raw: SevAsset[] | null; stand: string }>(sql`
    with lauf as (
      select i.id, i.started_at,
        coalesce(i.progress->'sevdeskWeb'->>'erstellt', to_char(i.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) as stand
      from lexoffice_imports i
      where i.source = 'sevdesk' and (i.progress->'sevdeskLists' ? 'Asset'
        or exists (select 1 from sevdesk_list_snapshots s where s.import_id = i.id and s.endpoint = 'Asset'))
      order by stand desc, i.started_at desc limit 1
    )
    select lauf.stand, (
      select s.raw from sevdesk_list_snapshots s
      where s.endpoint = 'Asset' and (s.import_id = lauf.id or s.created_at < lauf.started_at)
      order by s.created_at desc, s.id desc limit 1
    ) as raw
    from lauf`);
  if (!row) throw new SevdeskError(await missingReason());
  return { list: row.raw ?? [], stand: row.stand };
}

/** Warum es kein Verzeichnis gibt, nach dem letzten Lauf: noch nicht fertig, abgebrochen, von sevDesk abgelehnt oder nicht gesichert */
async function missingReason(): Promise<string> {
  const { lexofficeImports: runs } = schema;
  const [run] = await db
    .select({ status: runs.status, progress: runs.progress })
    .from(runs)
    .where(eq(runs.source, "sevdesk"))
    .orderBy(desc(runs.startedAt))
    .limit(1);
  if (!run) return "Zuerst den API-Token hinterlegen oder eine Sicherung aus der Web-Oberfläche hochladen.";
  if (run.status === "laeuft") return "Die Übernahme aus sevDesk läuft noch. Ruf die Anlagen ab, wenn sie fertig ist.";
  const refused = refusal(run.progress);
  if (refused)
    return `sevDesk hat das Anlagenverzeichnis nicht geliefert (${refused}). Ruf sevDesk später noch einmal ab oder lade eine neue Sicherung hoch. Bleibt es dabei, lege die Anlagen unter „Anlagen“ selbst an.`;
  if (!run.progress.sevdeskWeb) return "Zuerst den API-Token hinterlegen oder eine Sicherung aus der Web-Oberfläche hochladen.";
  if (run.status !== "fertig") return "Die letzte Übernahme ist nicht fertig geworden. Lade alle Teile der Sicherung noch einmal hoch.";
  return "Der Sicherung fehlt das Anlagenverzeichnis. Kopiere das Skript im Schritt „Sicherung aus der Web-Oberfläche“ neu, sichere noch einmal und lade alle Teile hoch. Fehlt es danach noch, liefert sevDesk es nicht; lege die Anlagen dann unter „Anlagen“ selbst an.";
}

/** Fehler, mit dem sevDesk /Asset beantwortet hat; null, wenn die Sicherung die Anfrage nicht enthält (wiedergabeFetch) */
function refusal(progress: LexofficeImportProgress): string | null {
  const message = progress.failed.find((f) => f.lexofficeId === "asset")?.message;
  return message && !message.includes("Nicht in der Sicherung") ? message : null;
}
