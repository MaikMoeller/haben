import type { Leistungsangabe } from "@haben/core";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";

/**
 * Rechnung zum Entwurf mit der Leistung, die sie nennt. null, wo es nichts abzugleichen gibt: bei einer Anzahlung steht die
 * Lieferung noch aus, und bei einer übernommenen Rechnung ohne Leistungszeitraum kennt nur das Original das Datum
 */
export type InvoiceRef = { id: string; number: string; service: Leistungsangabe | null };

/** Rechnungen zu Lieferscheinen, nach id */
export async function invoiceRefs(ids: string[]): Promise<Map<string, InvoiceRef>> {
  if (ids.length === 0) return new Map();
  const inv = schema.invoices;
  const rows = await db
    .select({
      id: inv.id,
      number: inv.number,
      belegdatum: inv.issueDate,
      leistungVon: inv.serviceFrom,
      leistungBis: inv.serviceTo,
      advanceType: inv.advanceType,
      variant: inv.variant,
      externalSource: inv.externalSource,
      lexofficeVoucherId: inv.lexofficeVoucherId,
    })
    .from(inv)
    .where(inArray(inv.id, ids));
  return new Map(
    rows.map(({ id, number, belegdatum, leistungVon, leistungBis, ...row }) => {
      const advance = row.variant === "abschlag" && row.advanceType !== "teilleistung";
      const unknown = (row.externalSource === schema.FREMDSYSTEM || row.lexofficeVoucherId !== null) && !leistungVon && !leistungBis;
      return [id, { id, number: number ?? "", service: advance || unknown ? null : { belegdatum, leistungVon, leistungBis } }];
    }),
  );
}
