import { isNotNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { importContactTags, type ImportedTags } from "../tags/index.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

/*
 * Tags der Kontakte aus einem Umzug (#2377), gemeinsam für sevDesk und FastBill. Was nicht wie in der Quelle ankommt, steht
 * unter den offenen Punkten des Abrufs. Die Regeln für einen zweiten Lauf stehen in `importContactTags`.
 */

/** Spalte an `contacts` mit der Kennung des Kontakts in der Quelle */
const SOURCE_ID = { sevdesk: schema.contacts.sevdeskId, fastbill: schema.contacts.fastbillId } as const;
export type TagSource = keyof typeof SOURCE_ID;

/** Offene Punkte zu Namen, die Haben anders oder gar nicht führt */
function tagProblems(source: TagSource, { adjusted, unusable, gone, skipped }: ImportedTags): LexofficeImportProgress["failed"] {
  const problem = (name: string, message: string) => ({ lexofficeId: `${source}/tag/${name}`, number: `Tag „${name}“`, message });
  return [
    ...adjusted.map(({ from, name }) => problem(from, `heißt in Haben „${name}“. Ein Tag hat dort kein Komma und höchstens 40 Zeichen.`)),
    ...unusable.map((name) => problem(name, "nicht übernommen, es bleibt kein Name übrig.")),
    ...gone.map((name) => problem(name, "nicht an alle Kontakte übernommen. In Haben ist er gelöscht oder mit einem anderen zusammengeführt.")),
    ...skipped.map((name) =>
      problem(name, "nicht an alle Kontakte übernommen. Sie hatten schon einen anderen Tag, der früher so hieß. Trage ihn bei Bedarf von Hand ein."),
    ),
  ];
}

/** Tags je Kennung in der Quelle an die Kontakte; ein Kontakt, den Haben nicht hat, bleibt aus */
export async function writeLegacyContactTags(tx: Tx, source: TagSource, tagsById: ReadonlyMap<string, readonly string[]>): Promise<ImportedTags> {
  const column = SOURCE_ID[source];
  const contacts = await tx.select({ id: schema.contacts.id, sourceId: column }).from(schema.contacts).where(isNotNull(column));
  const idBySource = new Map(contacts.map((contact) => [contact.sourceId, contact.id]));
  // Reihenfolge von `tagsById` behalten: Bei „Messe“ und „messe“ gilt die Schreibweise am ersten Kontakt
  const wanted = new Map([...tagsById].flatMap(([sourceId, names]) => (idBySource.has(sourceId) ? [[idBySource.get(sourceId)!, names] as const] : [])));
  return importContactTags(tx, wanted);
}

/** Trägt das Ergebnis in den Lauf ein; offene Punkte eines früheren Versuchs an den Tags sind damit erledigt */
export function recordTags(progress: LexofficeImportProgress, source: TagSource, result: ImportedTags) {
  const earlier = (id: string) => id === `${source}/tags` || id.startsWith(`${source}/tag/`);
  progress.failed = [...progress.failed.filter((point) => !earlier(point.lexofficeId)), ...tagProblems(source, result)];
  progress.contactTags = result.assigned;
}

/** Schritt eines laufenden Umzugs: Scheitert er, steht das unter den offenen Punkten, und der Umzug läuft weiter */
export async function importLegacyContactTags(
  actor: string,
  source: TagSource,
  tagsById: () => Promise<ReadonlyMap<string, readonly string[]>>,
  progress: LexofficeImportProgress,
): Promise<void> {
  try {
    const tags = await tagsById();
    // Erst nach der Transaktion eintragen: Scheitert sie noch beim Abschluss, holt der nächste Start den Schritt nach
    recordTags(progress, source, await withActor(actor, (tx) => writeLegacyContactTags(tx, source, tags)));
  } catch (error) {
    progress.failed.push({ lexofficeId: `${source}/tags`, number: "Tags der Kontakte", message: `nicht übernommen: ${progressMessage(error)}` });
  }
}
