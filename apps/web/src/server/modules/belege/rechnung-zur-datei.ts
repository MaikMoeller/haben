import type { InvoiceDocumentType } from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { originalSha256 } from "../../db/invoice-original.ts";
import { withdrawnIds } from "../../db/invoice-withdrawn.ts";
import { cancelledIds } from "../rechnungen/index.ts";

/** Die Ausgangsrechnung aus derselben Datei wie ein Beleg; `rechnungId` null, solange es keine gibt */
export interface RechnungZurDatei {
  rechnungId: string | null;
  rechnungStorniert: boolean;
  /** Statt eines Stornos ist ihre Übernahme zurückgenommen (#3969); `rechnungStorniert` gilt dann auch */
  rechnungZurueckgenommen: boolean;
  rechnungDocumentType: InvoiceDocumentType | null;
}

/**
 * Die festgeschriebene Rechnung aus derselben Datei (#2584) und ob sie storniert ist (#3543). Gibt es mehrere, etwa nach
 * Storno und neuer Übernahme, geht eine geltende vor.
 */
export async function rechnungZurDatei(sha256: string, q: Db | Tx = db): Promise<RechnungZurDatei> {
  const rechnungStorniert = sql<boolean>`${schema.invoices.id} in (${cancelledIds})`;
  const rechnungZurueckgenommen = sql<boolean>`${schema.invoices.id} in (${withdrawnIds})`;
  const [rechnung] = await q
    .select({ rechnungId: schema.invoices.id, rechnungStorniert, rechnungZurueckgenommen, rechnungDocumentType: schema.invoices.documentType })
    .from(schema.invoices)
    .where(and(eq(originalSha256, sha256), eq(schema.invoices.status, "final")))
    .orderBy(rechnungStorniert, rechnungZurueckgenommen)
    .limit(1);
  return rechnung ?? { rechnungId: null, rechnungStorniert: false, rechnungZurueckgenommen: false, rechnungDocumentType: null };
}
