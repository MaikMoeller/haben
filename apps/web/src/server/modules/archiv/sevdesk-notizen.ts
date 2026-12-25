import { SEV_FEED_NOTE } from "@haben/import";
import { and, eq, isNotNull } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { importLegacyContactNotes } from "../stammdaten/index.ts";
import { catchUpSevdeskStep } from "./sevdesk-nachholen.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

/*
 * Notizen aus sevDesk an die Kontakte (#2378), gelesen aus dem Archiv (legacy_feed_entries), nicht über die API. So bekommen
 * auch Umzüge ihre Notizen, die fertig waren, bevor Haben welche hatte, selbst wenn das Konto in sevDesk gekündigt ist.
 */

type FeedEntry = Pick<typeof schema.legacyFeedEntries.$inferSelect, "externalId" | "sourceUpdated" | "objectName" | "objectId" | "typeId" | "text" | "raw">;

const ACTOR = "system:sevdesk-notizen";
const FAILED_ID = "sevdesk/notizen";

/** Zeitpunkt, zu dem ein Eintrag in sevDesk entstand, wie sevDesk ihn schreibt; leer ohne Angabe */
export const createOf = (entry: Pick<FeedEntry, "raw">) => (typeof entry.raw.create === "string" ? entry.raw.create : "");

/** Notizen von Personen an Kontakten, je Notiz die jüngste Fassung */
export function latestContactNotes<E extends FeedEntry>(entries: readonly E[]): E[] {
  const latest = new Map<string, E>();
  for (const e of entries) {
    if (e.objectName !== "Contact" || e.typeId !== SEV_FEED_NOTE) continue;
    const known = latest.get(e.externalId);
    if (!known || Date.parse(e.sourceUpdated) > Date.parse(known.sourceUpdated)) latest.set(e.externalId, e);
  }
  return [...latest.values()];
}

/** Notizen aus dem Archiv mit Text */
async function archivedNotes(): Promise<FeedEntry[]> {
  const f = schema.legacyFeedEntries;
  const entries = await db
    .select({
      externalId: f.externalId,
      sourceUpdated: f.sourceUpdated,
      objectName: f.objectName,
      objectId: f.objectId,
      typeId: f.typeId,
      text: f.text,
      raw: f.raw,
    })
    .from(f)
    .where(and(eq(f.source, "sevdesk"), eq(f.objectName, "Contact"), eq(f.typeId, SEV_FEED_NOTE)));
  return latestContactNotes(entries).filter((entry) => entry.text?.trim());
}

/** Zeit der Notiz in sevDesk, ohne Angabe die ihres Stands; ist beides unlesbar, die der Übernahme */
function createdAt(entry: FeedEntry): Date {
  const time = Date.parse(createOf(entry) || entry.sourceUpdated);
  return Number.isNaN(time) ? new Date() : new Date(time);
}

/** Notizen an die Kontakte; die eines Kontakts, den Haben nicht hat, bleiben im Archiv */
async function writeNotes(tx: Tx, actor: string, entries: readonly FeedEntry[]): Promise<number> {
  const { contacts } = schema;
  const rows = await tx.select({ id: contacts.id, sevdeskId: contacts.sevdeskId }).from(contacts).where(isNotNull(contacts.sevdeskId));
  const contactOf = new Map(rows.map((row) => [row.sevdeskId, row.id]));
  const notes = entries.flatMap((entry) => {
    const contactId = contactOf.get(entry.objectId);
    return contactId ? [{ contactId, externalId: entry.externalId, text: entry.text!.trim(), createdAt: createdAt(entry) }] : [];
  });
  return importLegacyContactNotes(tx, actor, "sevdesk", notes);
}

/** Trägt das Ergebnis in den Lauf ein; der offene Punkt eines früheren Versuchs ist damit erledigt */
function recordNotes(progress: LexofficeImportProgress, count: number) {
  progress.failed = progress.failed.filter((point) => point.lexofficeId !== FAILED_ID);
  progress.contactNotes = count;
}

/** Schritt des Umzugs, nach dem Abruf des Verlaufs ins Archiv: Scheitert er, steht das unter den offenen Punkten, und der Umzug läuft weiter */
export async function importSevdeskContactNotes(actor: string, progress: LexofficeImportProgress): Promise<void> {
  try {
    const entries = await archivedNotes();
    // Erst nach der Transaktion eintragen: Scheitert sie noch beim Abschluss, holt der nächste Start den Schritt nach
    recordNotes(progress, await withActor(actor, (tx) => writeNotes(tx, actor, entries)));
  } catch (error) {
    progress.failed.push({ lexofficeId: FAILED_ID, number: "Notizen der Kontakte", message: `nicht übernommen: ${progressMessage(error)}` });
  }
}

/** Einmal nach dem Start, wie bei den Tags (sevdesk-tags.ts) */
export const catchUpSevdeskContactNotes = (): Promise<void> =>
  catchUpSevdeskStep(
    ACTOR,
    "contactNotes",
    async () => {
      const entries = await archivedNotes();
      return entries.length > 0 ? entries : null;
    },
    async (tx, progress, entries) => recordNotes(progress, await writeNotes(tx, ACTOR, entries)),
  );
