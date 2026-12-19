import { isDeepStrictEqual } from "node:util";
import { lexToCents, PapierkramApiError, type PapierkramClient, type PapierkramRecord } from "@haben/import";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { UserError } from "../../errors.ts";
import { attachOrderFiles, type LegacyOriginalFile, storeLegacyOrder } from "./legacy-store.ts";
import { papierkramContactId } from "./papierkram-kontakte.ts";
import { fallbackName } from "./umzug-gemeinsam.ts";

const text = z.string().nullish();
const cents = z.number().transform(lexToCents).pipe(z.int32()).nullish();

// EstimateWithDetailedEmbeds aus der OpenAPI, mit Originalbeleg und Positionen wie im Beispiel in #416.
const estimate = z.object({
  type: z.literal("estimate"),
  estimate_no: z.string().refine((value) => value.trim() !== ""),
  document_date: z.iso.date().refine((value) => !value.startsWith("0000")),
  state: z.string().refine((value) => value.trim() !== ""),
  customer: z.object({ id: z.number().int().positive(), name: text }).nullish(),
  billing: z.object({ company: text, contact_person: text }).nullish(),
  total_net: cents,
  total_vat: cents,
  total_gross: cents,
});

export async function importPapierkramEstimates(
  actor: string,
  importId: string,
  domain: string,
  client: PapierkramClient,
  progress: LexofficeImportProgress,
  signal: AbortSignal,
  save: () => Promise<void>,
): Promise<void> {
  const result = { imported: 0, known: 0, withoutPdf: 0, pdfNachgeholt: 0 };
  progress.papierkramEstimates = result;
  for await (const entry of client.list("estimates")) {
    signal.throwIfAborted();
    if (entry.state === "draft") continue;
    const externalId = `papierkram/${domain}/estimate/${entry.id}`;
    const orders = schema.legacyOrderDocuments;
    const [known] = await db
      .select({
        id: orders.id,
        number: orders.number,
        raw: orders.raw,
        hasPdf: sql<boolean>`exists (select 1 from legacy_order_files f where f.order_id = legacy_order_documents.id)`,
      })
      .from(orders)
      .where(eq(orders.externalId, externalId));
    try {
      if (known) {
        result.known += 1;
        if (!known.hasPdf) result.pdfNachgeholt += await retryEstimatePdf(actor, client, entry.id, known);
      } else {
        const raw = await client.detail("estimates", entry.id);
        if (raw.state === "draft") continue;
        const stored = await storeEstimate(actor, importId, domain, externalId, client, raw);
        if (stored) {
          result.imported += 1;
          if (!stored.files) result.withoutPdf += 1;
        } else result.known += 1;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof PapierkramApiError && [0, 401, 403, 429].includes(error.status)) throw error;
      if (!(error instanceof UserError || error instanceof PapierkramApiError)) throw error;
      progress.failed.push({ lexofficeId: externalId, number: typeof entry.estimate_no === "string" ? entry.estimate_no : "", message: error.message });
    }
    await save();
  }
}

async function estimatePdf(client: PapierkramClient, id: number, number: string): Promise<LegacyOriginalFile[]> {
  try {
    const pdf = await client.pdf("estimates", id);
    return [
      {
        ...pdf,
        filename: pdf.filename ?? fallbackName({ number, lexofficeId: String(id) }, "pdf", pdf.bytes),
        role: "pdf",
        sourceFileId: null,
      },
    ];
  } catch (error) {
    // Ein fehlendes PDF darf später nachgeladen werden. Anmelde- und Kontingentfehler gehen an den Abruf zurück.
    if (error instanceof PapierkramApiError && (error.status === 404 || (error.status >= 200 && error.status < 300))) return [];
    throw error;
  }
}

async function retryEstimatePdf(
  actor: string,
  client: PapierkramClient,
  id: number,
  archived: { id: string; number: string; raw: Record<string, unknown> },
): Promise<number> {
  const current = await client.detail("estimates", id);
  if (current.state === "draft") return 0;
  // Änderungen am Status ändern den Beleginhalt nicht. Bei anderen Änderungen muss eine Person das PDF prüfen.
  const content = ({ state: _state, record_state: _recordState, ...raw }: Record<string, unknown>) => raw;
  if (!isDeepStrictEqual(content(archived.raw), content(current)))
    throw new UserError("Das Papierkram-Angebot hat sich seit der Archivierung geändert. Reiche das passende Original-PDF nach Prüfung von Hand nach.");
  const files = await estimatePdf(client, id, archived.number);
  return files.length ? withActor(actor, (tx) => attachOrderFiles(tx, archived.id, files, "papierkram")) : 0;
}

async function storeEstimate(actor: string, importId: string, domain: string, externalId: string, client: PapierkramClient, raw: PapierkramRecord) {
  const parsed = estimate.safeParse(raw);
  if (!parsed.success) throw new UserError(`Papierkram-Angebot ${raw.id} hat ungültige Angebotsdaten.`);
  const data = parsed.data;
  const files = await estimatePdf(client, raw.id, data.estimate_no);
  return withActor(actor, async (tx) => {
    const [contact] = data.customer
      ? await tx
          .select({ id: schema.contacts.id })
          .from(schema.contacts)
          .where(eq(schema.contacts.papierkramId, papierkramContactId(domain, data.customer.id)))
      : [];
    return storeLegacyOrder(
      tx,
      {
        externalId,
        source: "papierkram",
        importId,
        kind: "AN",
        number: data.estimate_no,
        date: data.document_date,
        status: data.state,
        contactId: contact?.id ?? null,
        contactName: data.billing?.company || data.customer?.name || data.billing?.contact_person || "",
        currency: "EUR",
        net: data.total_net ?? null,
        tax: data.total_vat ?? null,
        gross: data.total_gross ?? null,
        raw,
      },
      files,
    );
  });
}
