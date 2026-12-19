import { isDeepStrictEqual } from "node:util";
import { mapPapierkramExpense, mapPapierkramInvoice, PapierkramApiError, type PapierkramClient, type PapierkramRecord } from "@haben/import";
import { and, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LegacyPayment, LexofficeImportProgress } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { latestFileStates, recordFileState } from "./dateistand.ts";
import { attachVoucherFiles, type LegacyOriginalFile, storeLegacyVoucher } from "./legacy-store.ts";
import { papierkramContactId } from "./papierkram-kontakte.ts";
import { fallbackName } from "./umzug-gemeinsam.ts";

type Resource = "invoices" | "vouchers";

export async function importPapierkramVouchers(
  actor: string,
  importId: string,
  domain: string,
  client: PapierkramClient,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
  save: () => Promise<void>,
): Promise<void> {
  const known = await db
    .select({ id: schema.lexofficeVouchers.id, key: schema.lexofficeVouchers.lexofficeId })
    .from(schema.lexofficeVouchers)
    .where(eq(schema.lexofficeVouchers.source, "papierkram"));
  const byKey = new Map(known.map(({ id, key }) => [key, id]));
  for (const resource of ["invoices", "vouchers"] as const) {
    for await (const entry of client.list(resource)) {
      signal.throwIfAborted();
      if (entry.state === "draft") continue;
      const externalId = `papierkram/${domain}/${resource === "invoices" ? "invoice" : "expense_voucher"}/${entry.id}`;
      progress.listed += 1;
      const knownId = byKey.get(externalId);
      try {
        if (knownId) {
          progress.files += await retryVoucherPdf(actor, importId, client, resource, entry, knownId);
          progress.skipped += 1;
        } else {
          const raw = await client.detail(resource, entry.id);
          const row = await importVoucher(actor, importId, domain, externalId, client, resource, raw);
          if (row) {
            progress.files += row.files;
            progress.imported += 1;
          } else progress.skipped += 1;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PapierkramApiError && [0, 401, 403, 429].includes(error.status)) throw error;
        if (!(error instanceof UserError || error instanceof PapierkramApiError)) throw error;
        const number = resource === "invoices" ? entry.invoice_no : entry.voucher_no;
        progress.failed.push({ lexofficeId: externalId, number: typeof number === "string" ? number : "", message: error.message });
      }
      await save();
    }
  }
}

async function fetchVoucherPdf(client: PapierkramClient, resource: Resource, raw: PapierkramRecord, number: string) {
  try {
    const pdf = await client.pdf(resource, raw.id);
    const file: LegacyOriginalFile = {
      ...pdf,
      filename: pdf.filename ?? fallbackName({ number, lexofficeId: String(raw.id) }, "pdf", pdf.bytes),
      role: "pdf",
      sourceFileId: null,
    };
    return { file, reason: null };
  } catch (error) {
    // Ein nicht lieferbares PDF bleibt nachladbar. Netzwerk-, Anmelde- und Kontingentfehler sollen den Lauf pausieren.
    if (!(error instanceof PapierkramApiError) || (error.status !== 404 && (error.status < 200 || error.status >= 300))) throw error;
    return { file: null, reason: error.message };
  }
}

async function canRetryVoucherPdf(voucherId: string, query: Tx | typeof db = db) {
  const [present] = await query
    .select({ id: schema.lexofficeVoucherFiles.id })
    .from(schema.lexofficeVoucherFiles)
    .where(and(eq(schema.lexofficeVoucherFiles.voucherId, voucherId), eq(schema.lexofficeVoucherFiles.role, "pdf")))
    .limit(1);
  return !present && (await latestFileStates([voucherId], query)).get(voucherId) !== "nachgeladen";
}

async function retryVoucherPdf(actor: string, importId: string, client: PapierkramClient, resource: Resource, raw: PapierkramRecord, voucherId: string) {
  if (!(await canRetryVoucherPdf(voucherId))) return 0;
  const [archived] = await db
    .select({ raw: schema.lexofficeVouchers.raw, number: schema.lexofficeVouchers.number })
    .from(schema.lexofficeVouchers)
    .where(eq(schema.lexofficeVouchers.id, voucherId));
  if (!archived) return 0;
  const current = await client.detail(resource, raw.id);
  if (current.state === "draft") return 0;
  const content = ({ state: _state, record_state: _recordState, paid_at_date: _paidAt, ...fields }: Record<string, unknown>) => fields;
  if (!isDeepStrictEqual(content(archived.raw), content(current))) {
    throw new UserError("Der Papierkram-Beleg wurde seit dem Archivieren geändert. Prüfe das ursprüngliche PDF vor dem Nachreichen.");
  }
  const { file } = await fetchVoucherPdf(client, resource, raw, archived.number);
  if (!file) return 0;
  return withActor(actor, async (tx) => {
    await tx.select({ id: schema.lexofficeVouchers.id }).from(schema.lexofficeVouchers).where(eq(schema.lexofficeVouchers.id, voucherId)).for("update");
    if (!(await canRetryVoucherPdf(voucherId, tx))) return 0;
    const files = await attachVoucherFiles(tx, voucherId, [file]);
    if (files && !unverifiedAttachments(resource, current))
      await recordFileState(
        tx,
        voucherId,
        { state: "nachgeladen", role: "pdf", sourceFileId: null, message: "Original-PDF aus Papierkram nachgeladen." },
        { actor, importId },
      );
    return files;
  });
}

function unverifiedAttachments(resource: Resource, raw: PapierkramRecord): boolean {
  // /pdf liefert eine PDF-Datei, belegt aber nicht die Vollständigkeit der gesondert referenzierten Originalanhänge.
  return resource === "vouchers" && Array.isArray(raw.documents) && raw.documents.length > 0;
}

function mapVoucher(resource: Resource, raw: PapierkramRecord) {
  try {
    return resource === "invoices" ? mapPapierkramInvoice(raw) : mapPapierkramExpense(raw);
  } catch (error) {
    throw new UserError(error instanceof Error ? error.message : "Die Papierkram-Rechnungsdaten sind ungültig.");
  }
}

async function importVoucher(
  actor: string,
  importId: string,
  domain: string,
  externalId: string,
  client: PapierkramClient,
  resource: Resource,
  raw: PapierkramRecord,
) {
  if (raw.state === "draft") return null;
  const mapped = mapVoucher(resource, raw);
  const { contactLexofficeId, fileIds: _fileIds, categories, ...voucher } = mapped.voucher;
  if (resource === "invoices" && !voucher.number) throw new UserError("Die Papierkram-Rechnung hat keine Rechnungsnummer.");
  const payment: LegacyPayment | null = mapped.payment.paidDate ? { status: "balanced", openAmount: 0, paidDate: mapped.payment.paidDate, items: [] } : null;
  const { file, reason } = await fetchVoucherPdf(client, resource, raw, voucher.number);
  return withActor(actor, async (tx) => {
    const [contact] = contactLexofficeId
      ? await tx
          .select({ id: schema.contacts.id })
          .from(schema.contacts)
          .where(eq(schema.contacts.papierkramId, papierkramContactId(domain, contactLexofficeId)))
      : [];
    const row = await storeLegacyVoucher(
      tx,
      {
        ...voucher,
        lexofficeId: externalId,
        source: "papierkram",
        importId,
        contactId: contact?.id ?? null,
        raw,
        categories: categories.map((item) => ({ ...item, name: item.categoryId })),
        payment,
      },
      file ? [file] : [],
    );
    if (row && unverifiedAttachments(resource, raw)) {
      await recordFileState(
        tx,
        row.id,
        {
          state: "anhang_fehlt",
          role: "anhang",
          sourceFileId: null,
          message: "Die Vollständigkeit der Papierkram-Originalanhänge ist ungeprüft. Prüfe die Quellanhänge und reiche fehlende Dateien nach.",
        },
        { actor, importId },
      );
    } else if (row && reason) {
      await recordFileState(tx, row.id, { state: "abruf_fehlgeschlagen", role: "pdf", sourceFileId: null, message: reason }, { actor, importId });
    }
    return row;
  });
}
