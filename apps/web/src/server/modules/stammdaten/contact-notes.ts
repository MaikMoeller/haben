import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LegacySource } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { zugangName } from "../../zugang-name.ts";

/**
 * Notizen am Kontakt (#2378): was sonst in keinem Feld steht, mit Autor und Zeit. Änderbar und löschbar, jede Fassung steht
 * im Audit-Log. Nur für den Inhaber: Seite und Suche sind für die Steuerberatung zu, im Änderungsprotokoll des
 * Jahresarchivs fehlt der Text (archiv/export-audit.ts).
 */

export class ContactNoteError extends UserError {}

const n = schema.contactNotes;

/** Längste Notiz, die sich in Haben schreiben lässt; eine übernommene kommt ungekürzt an */
export const MAX_NOTE_LENGTH = 10_000;

export const contactNoteTextSchema = z
  .string()
  .trim()
  .min(1, "Notiz ist leer")
  .max(MAX_NOTE_LENGTH, `Notiz ist zu lang, höchstens ${MAX_NOTE_LENGTH.toLocaleString("de-DE")} Zeichen`);

export interface ContactNote {
  id: string;
  text: string;
  createdAt: Date;
  /** Name des Zugangs, auch eines entfernten; null, wenn ein Hintergrundjob die Notiz übernommen hat */
  createdByName: string | null;
  updatedAt: Date | null;
  updatedByName: string | null;
  /** Programm, aus dem die Notiz kommt; null = in Haben geschrieben */
  source: LegacySource | null;
}

/** Notizen eines Kontakts, die neueste zuerst */
export async function listContactNotes(contactId: string): Promise<ContactNote[]> {
  const author = alias(schema.user, "author");
  const editor = alias(schema.user, "editor");
  return db
    .select({
      id: n.id,
      text: n.text,
      createdAt: n.createdAt,
      createdByName: zugangName(n.createdBy, author.name),
      updatedAt: n.updatedAt,
      updatedByName: zugangName(n.updatedBy, editor.name),
      source: n.source,
    })
    .from(n)
    .leftJoin(author, eq(author.id, n.createdBy))
    .leftJoin(editor, eq(editor.id, n.updatedBy))
    .where(eq(n.contactId, contactId))
    .orderBy(desc(n.createdAt), desc(n.id));
}

export async function createContactNote(actor: string, contactId: string, text: string): Promise<string> {
  return withActor(actor, (tx) => insertContactNote(tx, actor, contactId, { text }));
}

/** Notiz aus einer anderen Instanz (instanzwechsel): mit ihrer Zeit und Herkunft; Autor ist, wer sie übernimmt */
export interface ContactNoteOrigin {
  createdAt?: Date;
  updatedAt?: Date | null;
  source?: LegacySource | null;
  externalId?: string | null;
}

/** createContactNote in der Transaktion des Aufrufers */
export async function insertContactNote(
  tx: Tx,
  actor: string,
  contactId: string,
  { text, createdAt, updatedAt, source, externalId }: { text: string } & ContactNoteOrigin,
): Promise<string> {
  // Die Länge gilt nur fürs Schreiben: Eine übernommene Notiz darf länger sein und geht auch so in die nächste Instanz mit
  const checked = source ? text : contactNoteTextSchema.parse(text);
  // Wartet auf ein laufendes Löschen des Kontakts (#3830) und sieht danach, dass es ihn nicht mehr gibt
  const [contact] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("key share");
  if (!contact) throw new ContactNoteError("Kontakt nicht gefunden.");
  const [created] = await tx
    .insert(n)
    .values({ contactId, text: checked, createdBy: actor, createdAt, source, externalId, ...(updatedAt ? { updatedAt, updatedBy: actor } : {}) })
    .returning({ id: n.id });
  return created!.id;
}

/** Neuer Text; ein unveränderter zählt nicht als Änderung */
export async function updateContactNote(actor: string, id: string, text: string): Promise<void> {
  const checked = contactNoteTextSchema.parse(text);
  await withActor(actor, async (tx) => {
    const [note] = await tx.select({ text: n.text }).from(n).where(eq(n.id, id)).for("update");
    if (!note) throw new ContactNoteError("Notiz nicht gefunden.");
    if (note.text === checked) return;
    await tx.update(n).set({ text: checked, updatedBy: actor, updatedAt: sql`now()` }).where(eq(n.id, id));
  });
}

/** Löscht eine Notiz; ihr letzter Stand bleibt im Audit-Log */
export async function deleteContactNote(actor: string, id: string): Promise<void> {
  const deleted = await withActor(actor, (tx) => tx.delete(n).where(eq(n.id, id)).returning({ id: n.id }));
  if (deleted.length === 0) throw new ContactNoteError("Notiz nicht gefunden.");
}

/** Notiz aus einem anderen Programm, schon einem Kontakt in Haben zugeordnet */
export interface LegacyContactNote {
  contactId: string;
  externalId: string;
  text: string;
  createdAt: Date;
}

/** Je Einfügen höchstens so viele Zeilen; Postgres erlaubt 65535 Parameter je Anweisung */
const BATCH = 1000;

const noteKey = (contactId: string, externalId: string) => `${contactId}/${externalId}`;

/**
 * Notizen aus einem Umzug, auch zum wiederholten Mal: Was schon einmal ankam, kommt nicht noch einmal, auch nicht nach dem
 * Löschen in Haben und nicht, wenn die Notiz in der Quelle jetzt an einem anderen Kontakt hängt. Das entscheidet das
 * Audit-Log wie bei den Tags (tags/import-contact-tags.ts). Nur mit einem gelöschten Kontakt neu angelegt, kommen auch seine
 * Notizen wieder. In der Quelle später bearbeitet: Der neue Text kommt an, solange die Notiz in Haben unverändert ist.
 * Ergibt die Zahl der neuen.
 */
export async function importLegacyContactNotes(tx: Tx, actor: string, source: LegacySource, notes: readonly LegacyContactNote[]): Promise<number> {
  const isKnown = await knownNotes(tx, source);
  const fresh = notes.filter((note) => !isKnown(note));
  for (const start of Array.from({ length: Math.ceil(fresh.length / BATCH) }, (_, i) => i * BATCH)) {
    await tx.insert(n).values(fresh.slice(start, start + BATCH).map((note) => ({ ...note, source, createdBy: actor })));
  }
  await followSource(tx, source, notes.filter(isKnown));
  return fresh.length;
}

/** Ob eine Notiz schon einmal ankam: an diesem Kontakt oder an einem anderen, den es noch gibt */
async function knownNotes(tx: Tx, source: LegacySource): Promise<(note: LegacyContactNote) => boolean> {
  const a = schema.auditLog;
  const contactId = sql<string>`${a.newValue} ->> 'contact_id'`;
  const earlier = await tx
    .select({ contactId, externalId: sql<string>`${a.newValue} ->> 'external_id'`, contactExists: sql<boolean>`${schema.contacts.id} is not null` })
    .from(a)
    .leftJoin(schema.contacts, sql`${schema.contacts.id}::text = ${contactId}`)
    .where(and(eq(a.tableName, "contact_notes"), eq(a.action, "INSERT"), sql`${a.newValue} ->> 'source' = ${source}`));
  const atContact = new Set(earlier.map((row) => noteKey(row.contactId, row.externalId)));
  const elsewhere = new Set(earlier.filter((row) => row.contactExists).map((row) => row.externalId));
  return (note) => atContact.has(noteKey(note.contactId, note.externalId)) || elsewhere.has(note.externalId);
}

/** In der Quelle bearbeitete Notizen, die in Haben noch niemand geändert hat */
async function followSource(tx: Tx, source: LegacySource, notes: readonly LegacyContactNote[]): Promise<void> {
  const textOf = new Map(notes.map((note) => [note.externalId, note.text]));
  const untouched = await tx
    .select({ id: n.id, externalId: n.externalId, text: n.text })
    .from(n)
    .where(and(eq(n.source, source), isNull(n.updatedAt)));
  for (const note of untouched) {
    const text = textOf.get(note.externalId!);
    if (text !== undefined && text !== note.text)
      await tx
        .update(n)
        .set({ text })
        .where(and(eq(n.id, note.id), isNull(n.updatedAt)));
  }
}
