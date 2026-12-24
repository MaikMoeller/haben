/* Was der DATEV-Export zu den Zuordnungen nachlädt */

import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { allocationNotes } from "../bank/index.ts";

/** Notiz je Zuordnung (#2438); die Gegenzeile bekommt die der aufgehobenen */
export async function direktbuchungsNotizen(entries: readonly { sourceType: string; sourceId: string }[]): Promise<Map<string, string>> {
  const ids = entries.filter((e) => e.sourceType === "allocation").map((e) => e.sourceId);
  if (ids.length === 0) return new Map();
  const a = schema.allocations;
  const rows = await db.select({ id: a.id, reversesId: a.reversesId }).from(a).where(inArray(a.id, ids));
  const notes = await allocationNotes(rows.map((r) => r.reversesId ?? r.id));
  return new Map(rows.flatMap((r) => (notes.has(r.reversesId ?? r.id) ? [[r.id, notes.get(r.reversesId ?? r.id)!] as const] : [])));
}

/** Zuordnungen aus „Direkt buchen“ auf sonstige betriebliche Erträge; ihre Buchung und Gegenbuchung exportieren brutto (#2347) */
export async function sonstigeErtragsZuordnungen(entries: readonly { sourceType: string; sourceId: string }[]): Promise<Set<string>> {
  const ids = entries.filter((e) => e.sourceType === "allocation").map((e) => e.sourceId);
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: schema.allocations.id })
    .from(schema.allocations)
    .where(and(inArray(schema.allocations.id, ids), eq(schema.allocations.category, "sonstigeErtraege")));
  return new Set(rows.map((r) => r.id));
}
