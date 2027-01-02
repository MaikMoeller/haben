import { inArray } from "drizzle-orm";
import type { ListenZeitraum } from "../../../lib/listen-zeitraum.ts";
import { type Bestaetigungsfilter, bestaetigungPasst } from "../../../lib/verkaufslisten.ts";
import { db, schema } from "../../db/index.ts";
import { quoteBilledProblem } from "./confirmation-invoice.ts";
import { billedByConfirmation } from "./confirmation-invoiced.ts";
import { deliveryStatusByConfirmation } from "./delivery-notes-list.ts";
import { deliveredByConfirmation } from "./delivery-notes.ts";
import { listOrderConfirmations } from "./order-confirmations.ts";

/*
 * Liste der Auftragsbestätigungen, gefiltert nach Lieferstand (#2712) oder danach, ob noch etwas zu berechnen ist. Beides
 * ergibt sich aus Beleg, Lieferscheinen und Rechnungen; gefiltert wird deshalb hier über alle Treffer und nicht in SQL.
 */

/**
 * Bestätigungen, zu denen etwas geliefert (ohne `nurGeliefertes`: bestätigt) und noch auf keiner Rechnung und keinem Entwurf ist,
 * also wofür „Rechnung erstellen“ etwas vorschlägt. Wird ihr Angebot schon am Angebot oder über eine andere Fassung
 * abgerechnet, fehlen sie.
 */
async function unbilledConfirmations(ids: string[], nurGeliefertes: boolean): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const table = schema.orderConfirmations;
  const [rows, delivered, billed] = await Promise.all([
    db.select({ id: table.id, quoteId: table.quoteId, document: table.document }).from(table).where(inArray(table.id, ids)),
    nurGeliefertes ? deliveredByConfirmation(db, ids) : null,
    billedByConfirmation(db, ids),
  ]);
  const open = rows.filter(({ id, document }) =>
    document.lines.some(({ position, quantity }) => {
      const key = `${id}:${position}`;
      return Math.min(quantity, delivered ? (delivered.get(key) ?? 0) : quantity) > (billed.get(key) ?? 0);
    }),
  );
  const problems = await Promise.all(open.map(({ id, quoteId }) => quoteBilledProblem(quoteId, db, id)));
  return new Set(open.filter((_, i) => problems[i] === null).map((row) => row.id));
}

/** Seite der Auftragsbestätigungen mit Lieferstand, auf Wunsch nur mit einem Stand */
export async function listConfirmationsWithDelivery({
  status,
  nurGeliefertes = true,
  ...query
}: { search?: string; limit: number; offset: number; status?: Bestaetigungsfilter; nurGeliefertes?: boolean } & ListenZeitraum) {
  const list = await listOrderConfirmations(status ? { ...query, limit: Number.MAX_SAFE_INTEGER, offset: 0 } : query);
  const ids = list.data.map((row) => row.id);
  const [states, unbilled] = await Promise.all([deliveryStatusByConfirmation(ids), status === "berechnen" ? unbilledConfirmations(ids, nurGeliefertes) : null]);
  const rows = list.data.map((row) => ({ ...row, delivery: states.get(row.id)! }));
  if (!status) return { ...list, data: rows };
  const matches = rows.filter((row) => (status === "berechnen" ? unbilled!.has(row.id) : bestaetigungPasst(row.delivery, status)));
  return { data: matches.slice(query.offset, query.offset + query.limit), total: matches.length, limit: query.limit, offset: query.offset };
}
