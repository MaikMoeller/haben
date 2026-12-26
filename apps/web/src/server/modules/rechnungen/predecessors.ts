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

/** Zeitpunkt in Millisekunden, wie ihn `firstCreated` und `billedDuring` vergleichen */
export const momentOf = (column: SQL) => sql<number>`floor(extract(epoch from ${column}) * 1000)::float8`;

const moment = momentOf(sql`b.created_at`);

/** Wann die erste Rechnung der Kette entstand, in Millisekunden */
export const firstCreated = (id: SQL) => overChain<number>("invoices", id, sql`min(${moment})`);

/** Ab wann eine Rechnung gilt: schon als Entwurf oder erst festgeschrieben */
export type BilledSince = "created_at" | "locked_at";

/** Galt die Rechnung oder eine, die sie ersetzt, irgendwann zwischen `from` und `to` (ms), also ab `since` und noch nicht storniert? */
export const billedDuring = (id: SQL, { from, to }: { from: number; to: number }, since: BilledSince = "created_at") =>
  overChain<boolean>(
    "invoices",
    id,
    sql`bool_or(${momentOf(sql.raw(`b.${since}`))} < ${to}::float8 and not exists (select 1 from invoices s where s.corrects_id = b.id and s.kind = 'storno'
          and s.status = 'final' and ${momentOf(sql`s.created_at`)} <= ${from}::float8))`,
  );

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
