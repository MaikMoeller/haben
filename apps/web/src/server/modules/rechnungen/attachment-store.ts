import { and, asc, eq, inArray } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { removeFiles } from "../../datei-entfernen.ts";
import { withActor } from "../../db/actor.ts";
import { fileInUse, lockFileUse } from "../../db/file-in-use.ts";
import { db, type schema, type Db, type Tx } from "../../db/index.ts";
import { attachmentFileProblem, storeAttachmentFile, type AttachmentFile } from "../../pdf-anhang.ts";
import { loadFile } from "../../storage.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";
import { draftVersion } from "./draft-version.ts";

/**
 * Zusätzliche PDF-Anhänge an Rechnungen (#272), Angeboten (#415) und Vorlagen wiederkehrender Rechnungen (#2165), einmal gebaut: Prüfung der Datei, Dateiname,
 * Ablage unter SHA-256 mit Sperre auf den Hash, Auswahl für die E-Mail. Was je Belegart anders ist (Tabelle, Spalte des
 * Belegs, Sperre des Entwurfs, Fehlerart, Wortlaut), kommt als Beschreibung herein. Die Sperre nach dem Festschreiben
 * liegt in der Datenbank (invoice_attachments_locked in 0125, quote_attachments_locked in 0164).
 */

export { removeFiles };
export { attachmentFileIssue, attachmentFileProblem, attachmentFilename, storeAttachmentFile, type AttachmentFile } from "../../pdf-anhang.ts";
export type Attachment = { id: string; filename: string; size: number; sha256: string; createdAt: Date };
export type MailAttachment = { filename: string; content: Buffer; contentType: string };

type AttachmentTable = typeof schema.invoiceAttachments | typeof schema.quoteAttachments | typeof schema.recurringInvoiceAttachments;

export interface AttachmentOwner {
  /** Belegart für den Stand des Entwurfs (draft-version.ts); null = ohne Stand (Vorlage) */
  kind: "rechnung" | "angebot" | null;
  table: AttachmentTable;
  /** Spalte mit dem Beleg, an dem der Anhang hängt */
  owner: AnyPgColumn;
  /** Werte einer neuen Zeile für den Beleg */
  ownerValues: (ownerId: string) => Record<string, string | boolean>;
  /** Sperrt den Entwurf für die Transaktion; wirft, wenn es keiner (mehr) ist */
  lockDraft: (tx: Tx, ownerId: string) => Promise<unknown>;
  fail: (message: string) => Error;
  /** „je Rechnung“, „je Angebot“ */
  perOwner: string;
  /** „zu dieser Rechnung“, „zu diesem Angebot“ */
  ofOwner: string;
}

/** Welche der Dateien nach dem Löschen niemand mehr nutzt; in derselben Transaktion fragen */
export async function unusedFiles(tx: Tx, hashes: string[]): Promise<string[]> {
  const unused: string[] = [];
  for (const sha256 of new Set(hashes)) if (!(await fileInUse(tx, sha256))) unused.push(sha256);
  return unused;
}

/**
 * Sperrt Dateien, bevor die Transaktion etwas schreibt, das ins Audit-Log geht. Hochladen sperrt auch erst die Datei und dann
 * die Kette des Audit-Logs; andersherum verklemmten sich beide. Sortiert, damit zwei solche Transaktionen aufeinander warten.
 */
export async function lockFilesFirst(tx: Tx, files: { sha256: string }[]): Promise<void> {
  for (const sha256 of files.map((file) => file.sha256).sort()) await lockFileUse(tx, sha256);
}

/** Stand des Entwurfs, wenn der Editor ihn mit `basis` mitführt; eine Vorlage hat keinen */
const versionFor = ({ kind }: AttachmentOwner, tx: Tx, ownerId: string, basis: string | undefined) =>
  basis === undefined || kind === null ? null : draftVersion(tx, kind, ownerId);

/** Die Funktionen für die Anhänge einer Belegart */
export function attachmentStore(spec: AttachmentOwner) {
  const { table, owner, fail } = spec;
  const order = [asc(table.createdAt), asc(table.id)] as const;

  async function list(ownerId: string, q: Db | Tx = db): Promise<Attachment[]> {
    return q
      .select({ id: table.id, filename: table.filename, size: table.size, sha256: table.sha256, createdAt: table.createdAt })
      .from(table)
      .where(eq(owner, ownerId))
      .orderBy(...order);
  }

  async function insert(tx: Tx, ownerId: string, row: { filename: string; sha256: string; size: number; createdAt?: Date }): Promise<string> {
    const values = {
      ...spec.ownerValues(ownerId),
      filename: row.filename,
      mimeType: "application/pdf",
      sha256: row.sha256,
      size: row.size,
      ...(row.createdAt ? { createdAt: row.createdAt } : {}),
    };
    // Die Tabellen haben dieselben Spalten bis auf die des Belegs; die liefert ownerValues
    const [created] = await tx
      .insert(table)
      .values(values as never)
      .returning({ id: table.id });
    return created!.id;
  }

  /**
   * Neuer Stand des Entwurfs, wenn er vorher `basis` war: So führt der Editor seinen Stand mit, ohne die Änderung eines
   * anderen Tabs zu übernehmen (draft-version.ts); sonst null. Ohne `basis` undefined
   */
  async function nextVersion(tx: Tx, ownerId: string, basis: string | undefined, before: string | null) {
    if (basis === undefined) return undefined;
    return before === basis ? await versionFor(spec, tx, ownerId, basis) : null;
  }

  /**
   * Hängt eine PDF-Datei an einen Entwurf. Dieselbe Datei ein zweites Mal liefert den vorhandenen Anhang. Die Datei wird
   * unter der Sperre auf ihren Hash (lockFileUse) abgelegt, damit ein gleichzeitiges Entfernen derselben Datei an anderer
   * Stelle sie nicht nach dem Ablegen löscht; scheitert die Transaktion, bleibt sie unter ihrem Hash liegen, ohne Schaden.
   */
  async function add(
    actor: string,
    ownerId: string,
    file: AttachmentFile,
    basis?: string,
  ): Promise<{ id: string; duplicate: boolean; version?: string | null }> {
    const problem = attachmentFileProblem(file);
    if (problem) throw fail(problem);
    return withActor(actor, async (tx) => {
      await spec.lockDraft(tx, ownerId);
      const before = await versionFor(spec, tx, ownerId, basis);
      const stored = await storeAttachmentFile(tx, file);
      const existing = await list(ownerId, tx);
      const same = existing.find((a) => a.sha256 === stored.sha256);
      if (same) return { id: same.id, duplicate: true, version: await nextVersion(tx, ownerId, basis, before) };
      if (existing.length >= MAX_INVOICE_ATTACHMENTS) throw fail(`Höchstens ${MAX_INVOICE_ATTACHMENTS} Anhänge ${spec.perOwner}.`);
      const id = await insert(tx, ownerId, stored);
      return { id, duplicate: false, version: await nextVersion(tx, ownerId, basis, before) };
    });
  }

  /** Entfernt einen Anhang aus dem Entwurf; die Datei geht mit, solange sie sonst niemand nutzt */
  async function remove(actor: string, ownerId: string, attachmentId: string, basis?: string): Promise<{ version?: string | null }> {
    const { unused, next } = await withActor(actor, async (tx) => {
      await spec.lockDraft(tx, ownerId);
      const before = await versionFor(spec, tx, ownerId, basis);
      const [removed] = await tx
        .delete(table)
        .where(and(eq(table.id, attachmentId), eq(owner, ownerId)))
        .returning({ sha256: table.sha256 });
      if (!removed) throw fail("Anhang nicht gefunden.");
      return { unused: await unusedFiles(tx, [removed.sha256]), next: await nextVersion(tx, ownerId, basis, before) };
    });
    await removeFiles(unused);
    return { version: next };
  }

  /** Dateien der Anhänge eines Belegs, bevor er gelöscht wird (Entwurf löschen) */
  async function files(tx: Tx, ownerId: string): Promise<string[]> {
    return (await list(ownerId, tx)).map((a) => a.sha256);
  }

  /**
   * Übernimmt die Anhänge eines Belegs in einen neuen Entwurf (Kopieren, Rechnungskorrektur), in derselben Transaktion. Der Zeitpunkt des Anhängens bleibt der des Originals, sonst stünden alle Kopien gleichzeitig und ohne Reihenfolge.
   */
  async function copy(tx: Tx, fromId: string, toId: string): Promise<void> {
    await attachStored(tx, toId, await list(fromId, tx));
  }

  /**
   * Hängt Dateien, die schon im Speicher liegen (Kopie, Standardanhänge), an einen neuen Entwurf, in der Transaktion,
   * die ihn anlegt; die Sperre auf den Hash hält ein gleichzeitiges Entfernen ab, bis die neuen Zeilen sichtbar sind.
   */
  async function attachStored(tx: Tx, ownerId: string, rows: { filename: string; sha256: string; size: number; createdAt?: Date }[]): Promise<void> {
    for (const row of rows) {
      await lockFileUse(tx, row.sha256);
      await insert(tx, ownerId, row);
    }
  }

  /** Datei eines Anhangs zum Herunterladen, auch nach dem Festschreiben */
  async function load(id: string): Promise<{ filename: string; mimeType: string; bytes: Buffer } | null> {
    const [row] = await db.select({ filename: table.filename, mimeType: table.mimeType, sha256: table.sha256 }).from(table).where(eq(table.id, id));
    if (!row) return null;
    return { filename: row.filename, mimeType: row.mimeType, bytes: await loadFile(row.sha256) };
  }

  /** Die ausgewählten Anhänge für die E-Mail, in der Reihenfolge am Beleg; fremde Anhänge lehnt Haben ab */
  async function forMail(ownerId: string, ids: string[]): Promise<MailAttachment[]> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return [];
    const rows = await db
      .select({ filename: table.filename, mimeType: table.mimeType, sha256: table.sha256 })
      .from(table)
      .where(and(eq(owner, ownerId), inArray(table.id, wanted)))
      .orderBy(...order);
    if (rows.length !== wanted.length) throw fail(`Ein gewählter Anhang gehört nicht ${spec.ofOwner}.`);
    const result: MailAttachment[] = [];
    for (const row of rows) result.push({ filename: row.filename, content: await loadFile(row.sha256), contentType: row.mimeType });
    return result;
  }

  return { list, add, remove, files, copy, attachStored, load, forMail };
}
