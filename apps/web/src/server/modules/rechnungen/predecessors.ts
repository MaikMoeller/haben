import type { Delivery } from "@haben/core";
import { type SQL, sql } from "drizzle-orm";

const REPLACES = { delivery_notes: sql.raw("replaces_id"), invoices: sql.raw("replaces_invoice_id") };

/**
 * Wert über einen Beleg und seine Vorgänger; `value` liest ihre Zeilen als `b` und den Abstand zum Beleg als `chain.depth`.
 * Eine Korrektur des Lieferscheins und eine Ersatzrechnung stehen für denselben Vorgang wie der Beleg, den sie ersetzen.
 */
function overChain<T>(table: keyof typeof REPLACES, id: SQL, value: SQL): SQL<T> {
  const from = sql.raw(table);
  const replaces = REPLACES[table];
  return sql<T>`(
    with recursive chain as (
      select b.id, b.${replaces} as previous, 0 as depth from ${from} b where b.id = ${id}
      union all
      select b.id, b.${replaces}, chain.depth + 1 from chain join ${from} b on b.id = chain.previous
    ) select ${value} from chain join ${from} b on b.id = chain.id)`;
}

const moment = sql`floor(extract(epoch from b.created_at) * 1000)::float8`;

/** Wann die erste Rechnung der Kette entstand, in Millisekunden */
export const firstCreated = (id: SQL) => overChain<number>("invoices", id, sql`min(${moment})`);

/** Datum der ersten Rechnung der Kette: Ohne Leistungszeitraum nennt auch die Ersatzrechnung dessen Leistung */
export const firstIssueDate = (id: SQL) => overChain<string>("invoices", id, sql`(array_agg(b.issue_date order by chain.depth desc))[1]`);

/** Lieferdaten der Position auf dem Lieferschein und denen, die er ersetzt; eine erst später ergänzte Position hat weniger */
export const deliveryVersions = (id: SQL, position: SQL) =>
  overChain<Delivery["versions"]>(
    "delivery_notes",
    id,
    sql`jsonb_agg(jsonb_build_object('date', b.document ->> 'deliveryDate', 'recordedAt', ${moment}) order by chain.depth desc)
        filter (where b.document -> 'lines' @> jsonb_build_array(jsonb_build_object('position', ${position})))`,
  );
