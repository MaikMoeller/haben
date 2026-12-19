import { sql } from "drizzle-orm";
import { db } from "../../db/index.ts";
import { inVorlageRaw } from "../../db/vorlagegrundlage.ts";

/** Position eines Belegs in der Belegliste und seine Nachbarn, zum Durcharbeiten ohne Umweg über die Liste */
export interface DocumentNavigation {
  /** 1-basiert; 0, wenn es den Beleg nicht gibt */
  position: number;
  total: number;
  previousId: string | null;
  nextId: string | null;
  /** Nächster Beleg „Zu prüfen“ nach diesem, am Ende der Liste wieder von vorn; ohne den Beleg selbst */
  nextOpenId: string | null;
}

/*
 * Reihenfolge der Belegliste ohne gewählte Spalte (listDocuments): zuletzt hochgeladen zuerst, bei gleicher Zeit nach id.
 * „Davor“ in der Liste heißt also (uploaded_at, id) größer. Gezählt und gesucht wird in SQL, ohne alle Belege zu laden (#2118).
 */
const davor = sql`(d.uploaded_at, d.id) > (b.uploaded_at, b.id)`;
const danach = sql`(d.uploaded_at, d.id) < (b.uploaded_at, b.id)`;
const vonOben = sql`order by d.uploaded_at desc, d.id desc limit 1`;
/** Offen heißt „Zu prüfen“: `status = 'neu'` ohne Vorlagegrundlagen (abgelegt oder in Vorlage übernommen, #3298) */
const offen = sql`d.status = 'neu' and d.abgelegt_am is null and not ${inVorlageRaw("d")}`;

export async function documentNavigation(id: string): Promise<DocumentNavigation> {
  const [row] = await db.execute<{
    total: number;
    found: boolean;
    davor: number;
    previous_id: string | null;
    next_id: string | null;
    next_open_id: string | null;
  }>(sql`
    with b as (select uploaded_at, id from documents where id = ${id})
    select
      (select count(*)::int from documents) as total,
      exists (select from b) as found,
      (select count(*)::int from documents d, b where ${davor}) as davor,
      (select d.id from documents d, b where ${davor} order by d.uploaded_at, d.id limit 1) as previous_id,
      (select d.id from documents d, b where ${danach} ${vonOben}) as next_id,
      -- Nach dem Beleg keiner mehr offen: der oberste offene der Liste, der dann davor steht
      coalesce(
        (select d.id from documents d, b where ${offen} and ${danach} ${vonOben}),
        (select d.id from documents d where ${offen} and d.id <> ${id}::uuid ${vonOben})
      ) as next_open_id`);
  if (!row?.found) return { position: 0, total: row?.total ?? 0, previousId: null, nextId: null, nextOpenId: row?.next_open_id ?? null };
  return { position: row.davor + 1, total: row.total, previousId: row.previous_id, nextId: row.next_id, nextOpenId: row.next_open_id };
}
