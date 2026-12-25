import { and, eq, inArray } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { attachmentFileProblem, storeAttachmentFile, type AttachmentFile } from "../../pdf-anhang.ts";
import { loadFile } from "../../storage.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";
import { attachmentStore, type Attachment, type MailAttachment } from "./attachment-store.ts";
import { InvoiceError } from "./invoice-error.ts";
import { lockDraft } from "./invoice-drafts.ts";

/**
 * Zusätzliche Anhänge an Ausgangsrechnungen (#272): PDF-Dateien wie Stundenzettel oder Leistungsnachweise, die mit der
 * Rechnung verschickt werden. Hinzufügen und Entfernen im Entwurf in `invoice_attachments`; beim Festschreiben sperrt die
 * Datenbank sie mit der Rechnung (invoice_attachments_locked, 0125). Nach dem Festschreiben nachgereichte PDFs landen
 * append-only in `invoice_post_attachments`, damit Rechnung und Siegel unverändert bleiben (§ 147 Abs. 1 Nr. 3 AO).
 * Eine Rechnungskorrektur übernimmt beide Arten in ihren Entwurf (gleiche Dateien, neue Zeilen).
 * Das Rechnungsbild bleibt unverändert; ins XML (bei ZUGFeRD im PDF) kommen sie nur mit „Anhänge in die E-Rechnung“ (e-rechnung-unterlagen.ts, #1279).
 */

export type InvoiceAttachment = Attachment;
export { attachmentFileIssue, attachmentFileProblem, attachmentFilename, removeFiles, storeAttachmentFile, unusedFiles } from "./attachment-store.ts";

const store = attachmentStore({
  kind: "rechnung",
  table: schema.invoiceAttachments,
  owner: schema.invoiceAttachments.invoiceId,
  ownerValues: (invoiceId) => ({ invoiceId }),
  lockDraft: (tx, invoiceId) => lockDraft(tx, invoiceId),
  fail: (message) => new InvoiceError(message),
  perOwner: "je Rechnung",
  ofOwner: "zu dieser Rechnung",
});

const byCreatedAt = (a: Attachment, b: Attachment) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);

export async function listInvoiceAttachments(invoiceId: string, q: Db | Tx = db): Promise<Attachment[]> {
  const [draftRows, postRows] = await Promise.all([
    store.list(invoiceId, q),
    q
      .select({
        id: schema.invoicePostAttachments.id,
        filename: schema.invoicePostAttachments.filename,
        size: schema.invoicePostAttachments.size,
        sha256: schema.invoicePostAttachments.sha256,
        createdAt: schema.invoicePostAttachments.createdAt,
      })
      .from(schema.invoicePostAttachments)
      .where(eq(schema.invoicePostAttachments.invoiceId, invoiceId)),
  ]);
  return [...draftRows, ...postRows].sort(byCreatedAt);
}

/** Nur die Anhänge aus dem Entwurf, die mit der Rechnung festgeschrieben werden, ohne nachgereichte */
export const listDraftAttachments = store.list;

export const addInvoiceAttachment = store.add;

async function anEntwurf(attachmentId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: schema.invoices.status })
    .from(schema.invoiceAttachments)
    .innerJoin(schema.invoices, eq(schema.invoices.id, schema.invoiceAttachments.invoiceId))
    .where(eq(schema.invoiceAttachments.id, attachmentId));
  return row?.status === "draft";
}

/** Für Zugänge ohne festgeschriebene Rechnungen (#607): wirft, wenn die Rechnung kein Entwurf ist */
export async function nurEntwurf(invoiceId: string): Promise<void> {
  const [invoice] = await db.select({ status: schema.invoices.status }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  if (invoice?.status !== "draft") throw new InvoiceError("Nur an Entwürfen.");
}

/**
 * Reicht eine PDF-Datei an einer festgeschriebenen Rechnung nach (`invoice_post_attachments`, append-only).
 * Entwürfe werden abgelehnt; Duplikate (gegen Entwurfs- wie nachgereichte Anhänge) liefern den vorhandenen Anhang,
 * und das Limit von MAX_INVOICE_ATTACHMENTS gilt für beide zusammen.
 */
export async function addPostInvoiceAttachment(actor: string, invoiceId: string, file: AttachmentFile): Promise<{ id: string; duplicate: boolean }> {
  const problem = attachmentFileProblem(file);
  if (problem) throw new InvoiceError(problem);
  return withActor(actor, async (tx) => {
    const [invoice] = await tx
      .select({ id: schema.invoices.id, lockedAt: schema.invoices.lockedAt })
      .from(schema.invoices)
      .where(eq(schema.invoices.id, invoiceId))
      .for("update");
    if (!invoice) throw new InvoiceError("Rechnung nicht gefunden.");
    if (!invoice.lockedAt) throw new InvoiceError("Nachreichen ist nur an festgeschriebenen Rechnungen möglich.");
    const stored = await storeAttachmentFile(tx, file);
    const existing = await listInvoiceAttachments(invoiceId, tx);
    const same = existing.find((a) => a.sha256 === stored.sha256);
    if (same) return { id: same.id, duplicate: true };
    if (existing.length >= MAX_INVOICE_ATTACHMENTS) throw new InvoiceError(`Höchstens ${MAX_INVOICE_ATTACHMENTS} Anhänge je Rechnung.`);
    const [created] = await tx
      .insert(schema.invoicePostAttachments)
      .values({
        invoiceId,
        filename: stored.filename,
        mimeType: "application/pdf",
        sha256: stored.sha256,
        size: stored.size,
      })
      .returning({ id: schema.invoicePostAttachments.id });
    return { id: created!.id, duplicate: false };
  });
}

/** Hängt je nach Status an einen Entwurf (mit Stand) oder an eine festgeschriebene Rechnung an (für die UI) */
export async function uploadInvoiceAttachment(
  actor: string,
  invoiceId: string,
  file: AttachmentFile,
  basis?: string,
): Promise<{ id: string; duplicate: boolean; version?: string | null }> {
  if (basis === undefined) {
    const [invoice] = await db.select({ lockedAt: schema.invoices.lockedAt }).from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
    if (invoice?.lockedAt) {
      const added = await addPostInvoiceAttachment(actor, invoiceId, file);
      return { ...added, version: undefined };
    }
  }
  return addInvoiceAttachment(actor, invoiceId, file, basis);
}

export const removeInvoiceAttachment = store.remove;

export async function loadInvoiceAttachment(id: string, { nurEntwuerfe = false } = {}): Promise<{ filename: string; mimeType: string; bytes: Buffer } | null> {
  const fromDraft = await store.load(id);
  if (nurEntwuerfe && !(await anEntwurf(id))) return null;
  if (fromDraft) return fromDraft;
  const [row] = await db
    .select({
      filename: schema.invoicePostAttachments.filename,
      mimeType: schema.invoicePostAttachments.mimeType,
      sha256: schema.invoicePostAttachments.sha256,
    })
    .from(schema.invoicePostAttachments)
    .where(eq(schema.invoicePostAttachments.id, id));
  if (!row) return null;
  return { filename: row.filename, mimeType: row.mimeType, bytes: await loadFile(row.sha256) };
}

/** Dateien der Anhänge einer Rechnung, bevor sie gelöscht wird (Entwurf löschen) */
export const attachmentFiles = store.files;

export async function attachmentsForMail(invoiceId: string, ids: string[]): Promise<MailAttachment[]> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const [draftRows, postRows] = await Promise.all([
    db
      .select({
        filename: schema.invoiceAttachments.filename,
        mimeType: schema.invoiceAttachments.mimeType,
        sha256: schema.invoiceAttachments.sha256,
        createdAt: schema.invoiceAttachments.createdAt,
        id: schema.invoiceAttachments.id,
      })
      .from(schema.invoiceAttachments)
      .where(and(eq(schema.invoiceAttachments.invoiceId, invoiceId), inArray(schema.invoiceAttachments.id, wanted))),
    db
      .select({
        filename: schema.invoicePostAttachments.filename,
        mimeType: schema.invoicePostAttachments.mimeType,
        sha256: schema.invoicePostAttachments.sha256,
        createdAt: schema.invoicePostAttachments.createdAt,
        id: schema.invoicePostAttachments.id,
      })
      .from(schema.invoicePostAttachments)
      .where(and(eq(schema.invoicePostAttachments.invoiceId, invoiceId), inArray(schema.invoicePostAttachments.id, wanted))),
  ]);
  const rows = [...draftRows, ...postRows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  if (rows.length !== wanted.length) throw new InvoiceError("Ein gewählter Anhang gehört nicht zu dieser Rechnung.");
  const result: MailAttachment[] = [];
  for (const row of rows) result.push({ filename: row.filename, content: await loadFile(row.sha256), contentType: row.mimeType });
  return result;
}

/** Übernimmt die Anhänge einer Rechnung (Entwurf + nachgereichte) in den Entwurf ihrer Rechnungskorrektur, in dessen Transaktion (#2166) */
export async function copyInvoiceAttachments(tx: Tx, fromId: string, toId: string): Promise<void> {
  await store.attachStored(tx, toId, await listInvoiceAttachments(fromId, tx));
}

/** Hängt Dateien, die schon im Speicher liegen, in einer laufenden Transaktion an (Stundennachweis beim Festschreiben, #417) */
export const attachStoredToInvoice = store.attachStored;
