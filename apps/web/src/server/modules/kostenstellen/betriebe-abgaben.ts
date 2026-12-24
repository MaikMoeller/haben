import { and, eq, inArray, isNull, or } from "drizzle-orm";
import { schema, type Db, type Tx } from "../../db/index.ts";

/** Ob die Anlage EÜR des Jahres gemeinsam oder für einen der Betriebe `betriebIds` (null zählt nicht) abgegeben ist */
export async function euerAbgegeben(q: Db | Tx, year: number, betriebIds: readonly (string | null)[]): Promise<boolean> {
  const s = schema.annualSubmissions;
  const ids = [...new Set(betriebIds)].filter((id): id is string => id !== null);
  const [abgabe] = await q
    .select({ id: s.id })
    .from(s)
    .where(
      and(
        eq(s.form, "euer"),
        eq(s.year, year),
        eq(s.ok, true),
        inArray(s.kind, ["send", "vermerk"]),
        ids.length > 0 ? or(isNull(s.betriebId), inArray(s.betriebId, ids)) : isNull(s.betriebId),
      ),
    )
    .limit(1);
  return abgabe !== undefined;
}
