import { LAUT_BELEG, lautBelegAus } from "./laut-beleg.ts";
import type { ExtractedFields } from "./extraction.ts";
import { readEInvoice } from "@haben/dokumente";
import { and, eq, ne, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";

/** Schlüssel in `documents.extraction` für den Zeitpunkt der Auslesung (ISO 8601); ältere Auslesungen haben ihn nicht */
export const EXTRACTED_AT = "extractedAt";

/** Zeitpunkt der letzten Auslesung aus `documents.extraction`, null ohne Angabe */
export function extractedAt(extraction: Record<string, unknown> | null): string | null {
  const value = extraction?.[EXTRACTED_AT];
  return typeof value === "string" ? value : null;
}

/** Schlüssel in `documents.extraction`: Die Datei ist eine E-Rechnung, auch wenn danach die KI sie ausgelesen hat (#4058) */
export const E_RECHNUNG = "eRechnung";

/** Hat Haben die Datei als E-Rechnung erkannt? Eine XML-Datei zählt auch dann, wenn sie sich nicht lesen ließ */
export function istERechnung(doc: Pick<typeof schema.documents.$inferSelect, "extractedBy" | "mimeType" | "extraction">): boolean {
  return doc.extractedBy === "zugferd" || doc.extractedBy === "xrechnung" || doc.mimeType === "application/xml" || doc.extraction?.[E_RECHNUNG] === true;
}

/** Herkunft und Markierungen am Beleg bleiben auch nach späterem Speichern von Hand erhalten. */
export function auslesungMitHerkunft(doc: typeof schema.documents.$inferSelect, daten: Record<string, unknown>, fields: ExtractedFields, keinBeleg: boolean) {
  return {
    ...daten,
    // Liste, Suche und Detailseite lesen die Entscheidung (#2353, #3007, #2584)
    keinBeleg,
    ...(keinBeleg ? {} : { [LAUT_BELEG]: lautBelegAus(fields) }),
    // Die KI überschreibt die Quelle einer E-Rechnung. Dass die Datei eine ist, bleibt (#4058).
    ...(istERechnung(doc) ? { [E_RECHNUNG]: true } : {}),
    [EXTRACTED_AT]: new Date().toISOString(),
  };
}

/**
 * Der Beleg, dessen Auslesung gilt: er selbst, nach „Neu erfassen“ (reenterDocument) der stornierte Vorgänger, auch über
 * mehrere Schritte. Die Neuerfassung nutzt dieselbe Datei, aber ohne die Auslesung der KI; liest die KI sie neu aus, gilt
 * die neue. `union` statt `union all` beendet die Suche auch, falls sich Belege im Kreis ersetzen.
 */
export async function belegMitAuslesung(documentId: string, q: Db | Tx = db) {
  const [zeile] = await q.execute<{
    id: string;
    girocode: unknown;
    lieferantIban: string | null;
    lautBeleg: unknown;
    waehrung: string | null;
  }>(sql`with recursive kette(id, vorgaenger, ausgelesen) as (
    select id, replaces_document_id, extraction is not null from documents where id = ${documentId}
    union select d.id, d.replaces_document_id, d.extraction is not null
      from kette join documents d on d.id = kette.vorgaenger where not kette.ausgelesen
  ) select d.id, d.extraction->'girocode' as girocode, d.extraction->>'lieferantIban' as "lieferantIban",
    d.extraction->'lautBeleg' as "lautBeleg", d.extraction->>'waehrung' as waehrung
    from kette join documents d using(id) where ausgelesen`);
  return zeile;
}

type Stufe = { extraction: Record<string, unknown> | null; replacesDocumentId: string | null };

/** Die jüngste Auslesung in der Kette der Neuerfassungen: Eine spätere überholt die davor */
function juengsteAuslesung(doc: Stufe, vorgaenger: (Stufe & { id: string })[]): Record<string, unknown> | null {
  if (doc.extraction) return doc.extraction;
  const davor = vorgaenger.find((d) => d.id === doc.replacesDocumentId);
  return davor ? juengsteAuslesung(davor, vorgaenger) : null;
}

/**
 * Was der Hinweis zur E-Rechnung über die Datei wissen muss (#4058): ob sie eine E-Rechnung ist, ob sie der Vertrag
 * eines Dauerbelegs ist und ob sie als eigene Ausgangsrechnung oder Gutschrift eines Kunden erkannt ist (dort ist niemand
 * der Lieferant). Nach „Neu erfassen“ auch über den stornierten Beleg mit derselben Datei; für die Erkennung nur, solange
 * die Neuerfassung nicht selbst ausgelesen ist. Selbst bekommt sie nur die Daten einer E-Rechnung (#4121): Mit der
 * Auslesung der KI gälte sie als neu ausgelesen (ki-iban-abgleich.ts), mit Dauerbeleg als dessen Beleg zum Termin
 * (dauerbelege-lauf.ts).
 */
export async function dateiAngaben(
  doc: Pick<typeof schema.documents.$inferSelect, "id" | "sha256" | "replacesDocumentId" | "recurringDocumentId" | "extractedBy" | "mimeType" | "extraction">,
): Promise<{ eRechnung: boolean; ausDauerbeleg: boolean; ausgang: boolean }> {
  const { id, extractedBy, mimeType, extraction, recurringDocumentId, replacesDocumentId, sha256 } = schema.documents;
  const gleiche = doc.replacesDocumentId
    ? await db
        .select({ id, extractedBy, mimeType, extraction, recurringDocumentId, replacesDocumentId })
        .from(schema.documents)
        .where(and(eq(sha256, doc.sha256), ne(id, doc.id)))
    : [];
  const alle = [doc, ...gleiche];
  const ausgelesen = juengsteAuslesung(doc, gleiche);
  return {
    eRechnung: alle.some(istERechnung),
    ausDauerbeleg: alle.some((d) => d.recurringDocumentId !== null),
    ausgang: Boolean(ausgelesen?.eigeneRechnung || ausgelesen?.gutschrift),
  };
}

/** Merkt sich an einem Beleg, dessen Angaben aus einem anderen kommen (Duplizieren), ob die neue Datei eine E-Rechnung ist; ausgelesen wird sie nicht */
export async function merkeERechnung(actor: string, id: string, file: { bytes: Uint8Array; mimeType: string; filename: string }) {
  if (!(await readEInvoice(file).catch(() => null))) return;
  await withActor(actor, (tx) =>
    tx
      .update(schema.documents)
      .set({ extraction: { [E_RECHNUNG]: true } })
      .where(eq(schema.documents.id, id)),
  );
}
