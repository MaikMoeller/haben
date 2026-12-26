import { invoiceOpen } from "@haben/core";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { paidByTarget } from "./zahlungsstand.ts";

const festgeschrieben = (invoiceIds: readonly string[]) =>
  and(inArray(schema.invoices.correctsId, [...invoiceIds]), eq(schema.invoices.kind, "korrektur"), eq(schema.invoices.status, "final"));

/**
 * Festgeschriebene Korrekturen einer Rechnung mit offenem Rest (ein Guthaben des Kunden, also negativ): die eine Stelle für
 * Skonto nach Korrekturen im Bankabgleich (#1398) und das Ausbuchen danach (#2136). Eine Korrektur
 * korrigiert immer die Rechnung selbst; storniert wird sie nur mit ihr, und eine stornierte Rechnung lässt sich nicht mehr ausbuchen.
 */
export async function offeneKorrekturen(invoiceId: string, q: Db | Tx = db): Promise<{ id: string; open: number }[]> {
  const rows = await q
    .select()
    .from(schema.invoices)
    .where(festgeschrieben([invoiceId]));
  const paid = await paidByTarget(
    "invoice_id",
    rows.map((row) => row.id),
    q,
  );
  return rows.map((row) => ({ id: row.id, open: invoiceOpen({ ...row, paid: paid.get(row.id) ?? 0, cancelled: false }) })).filter(({ open }) => open < 0);
}

/** Alle festgeschriebenen Korrekturen der Rechnungen, ob offen, verrechnet oder erstattet */
export async function korrekturenVon(invoiceIds: readonly string[], q: Db | Tx): Promise<string[]> {
  const rows = await q.select({ id: schema.invoices.id }).from(schema.invoices).where(festgeschrieben(invoiceIds));
  return rows.map(({ id }) => id);
}
