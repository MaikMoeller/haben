import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema, type Tx } from "../../db/index.ts";
import { isUniqueViolation } from "../../errors.ts";
import { storeFile } from "../../storage.ts";
import { melden } from "../webhooks/index.ts";
import type { DocumentInput } from "./beleg-schema.ts";
import { updateDocumentIn } from "./beleg-speichern.ts";
import { findDocumentByReference, type DocumentReference } from "./external-reference.ts";
import { sperreEigeneKonten, sperreKostenstellen } from "./positionen.ts";

/**
 * Beleg mit dieser Datei; nach einem Storno mit Neuerfassung (#237) der neueste, also die Neuerfassung. Belege aus einem
 * Dauerbeleg zählen nicht: Sie teilen sich den Vertrag, der als eigener Beleg hochgeladen werden darf.
 */
async function latestWithFile(tx: Tx, sha256: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: schema.documents.id })
    .from(schema.documents)
    .where(and(eq(schema.documents.sha256, sha256), isNull(schema.documents.recurringDocumentId)))
    .orderBy(desc(schema.documents.uploadedAt))
    .limit(1);
  return row?.id ?? null;
}

export interface UploadResult {
  id: string;
  /** Kein neuer Beleg: dieselbe Datei oder dieselbe externe Referenz gab es schon, id ist dieser Beleg */
  duplicate: boolean;
}

/** Legt die Datei unter der Sperre bis zum Commit der Belegzeile ab, mit `fields` gleich ausgefüllt. */
export async function insertDocument(
  actor: string,
  row: { bytes: Uint8Array; filename: string; mimeType: string; note: string; reference: DocumentReference | null },
  fields: DocumentInput | null,
): Promise<UploadResult> {
  const { bytes, reference, ...values } = row;
  // Vor dem Speichern: Wer dieselbe Referenz erneut schickt, hinterlässt keine zweite Datei
  const known = reference && (await findDocumentByReference(reference));
  if (known) return { id: known.id, duplicate: true };

  return withActor(actor, async (tx) => {
    const sha256 = await storeFile(bytes, tx);
    const existing = await latestWithFile(tx, sha256);
    if (existing) return { id: existing, duplicate: true };
    // Das Anlegen schreibt ins Audit-Log; die eigenen Konten der Positionen deshalb vorher sperren (sperreEigeneKonten)
    if (fields) {
      await sperreEigeneKonten(tx, fields.positions ?? []);
      await sperreKostenstellen(tx, fields.positions ?? []);
    }
    const [created] = await tx
      .insert(schema.documents)
      .values({ ...values, sha256, size: bytes.byteLength, ...reference })
      // Eindeutig ist die Datei nur außerhalb der Neuerfassungen und Dauerbelege (documents_sha256)
      .onConflictDoNothing({
        target: schema.documents.sha256,
        where: sql`${schema.documents.replacesDocumentId} is null and ${schema.documents.recurringDocumentId} is null`,
      })
      .returning({ id: schema.documents.id });
    if (!created) return { id: (await latestWithFile(tx, sha256))!, duplicate: true };
    if (fields) await updateDocumentIn(tx, created.id, fields);
    await melden(tx, "beleg.hochgeladen", created.id);
    return { id: created.id, duplicate: false };
  }).catch(async (error: unknown) => {
    // Gleichzeitig mit derselben Referenz angelegt: der andere Beleg gilt. Eine dritte Anfrage könnte die eigene Datei gerade nutzen.
    const winner = reference && isUniqueViolation(error, "documents_external_ref") ? await findDocumentByReference(reference) : null;
    if (!winner) throw error;
    return { id: winner.id, duplicate: true };
  });
}
