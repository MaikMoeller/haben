import { invoiceOpen } from "@haben/core";
import { and, eq } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { offeneKorrekturen } from "../rechnungen/index.ts";
import { settledOn } from "./settled-amounts.ts";

/**
 * Was sich von einer Rechnung noch als Skonto oder Forderungsausfall ausbuchen lässt (#2136): der offene Betrag, gemindert
 * um die offenen Korrekturen, nicht unter 0. Die Korrektur hat das Entgelt schon gemindert (§ 17 Abs. 1 UStG); ein
 * Forderungsausfall (§ 17 Abs. 2 Nr. 1 UStG) darf es nicht noch einmal mindern. Ein Guthaben (offen unter 0) bleibt, wie es ist.
 * Im Ausbuchen erst nach lockInvoice aufrufen: Das Festschreiben einer Korrektur sperrt dieselbe Rechnung.
 */
export async function ausbuchbarerRest(
  invoiceId: string,
  q: Db | Tx = db,
): Promise<{ offen: number; korrekturen: { id: string; open: number }[]; rest: number }> {
  const [invoice] = await q.select().from(schema.invoices).where(eq(schema.invoices.id, invoiceId));
  if (invoice?.status !== "final") return { offen: 0, korrekturen: [], rest: 0 };
  const [storno] = await q
    .select({ id: schema.invoices.id })
    .from(schema.invoices)
    .where(and(eq(schema.invoices.correctsId, invoiceId), eq(schema.invoices.kind, "storno"), eq(schema.invoices.status, "final")));
  const offen = invoiceOpen({ ...invoice, paid: await settledOn(q, "invoice_id", invoiceId), cancelled: storno !== undefined });
  if (offen <= 0) return { offen, korrekturen: [], rest: offen };
  const korrekturen = await offeneKorrekturen(invoiceId, q);
  return { offen, korrekturen, rest: Math.max(0, offen + korrekturen.reduce((sum, k) => sum + k.open, 0)) };
}
