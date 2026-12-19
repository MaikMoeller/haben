import { and, count, desc, eq, lt, sql } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import type { AbrufAnbieter, AbrufErgebnis } from "../../../lib/abrufprotokoll.ts";

export type AbrufLauf = typeof schema.abrufLaeufe.$inferSelect;

export interface AbrufprotokollFilter {
  anbieter?: AbrufAnbieter;
  ergebnis?: AbrufErgebnis;
  /** Tag des Laufs in Deutschland, beide Grenzen eingeschlossen */
  von?: string;
  bis?: string;
  /** Ältere Läufe als diese ID („Mehr anzeigen“) */
  before?: number;
  limit?: number;
}

export interface AbrufprotokollSeite {
  eintraege: AbrufLauf[];
  gesamt: number;
  /** Ob hinter der Seite noch ältere Läufe liegen; unabhängig von `gesamt`, das im Hintergrund wachsen kann */
  hatMehr: boolean;
  /** Jüngster Lauf ohne Filter, für den Stand in der Überschrift */
  letzter: Pick<AbrufLauf, "anbieter" | "ergebnis" | "gestartetAm"> | null;
}

const HOECHSTENS = 500;

/** Läufe für das Protokoll, neueste zuerst; `before` lädt bei „Mehr anzeigen“ ältere nach */
export async function listAbrufLaeufe(filter: AbrufprotokollFilter = {}): Promise<AbrufprotokollSeite> {
  const bedingungen = [
    ...(filter.anbieter ? [eq(schema.abrufLaeufe.anbieter, filter.anbieter)] : []),
    ...(filter.ergebnis ? [eq(schema.abrufLaeufe.ergebnis, filter.ergebnis)] : []),
    // Der Lauf zeigt seinen Zeitpunkt in deutscher Zeit; der Tag muss dazu passen, nicht der UTC-Tag
    ...(filter.von ? [sql`(${schema.abrufLaeufe.gestartetAm} at time zone 'Europe/Berlin')::date >= ${filter.von}::date`] : []),
    ...(filter.bis ? [sql`(${schema.abrufLaeufe.gestartetAm} at time zone 'Europe/Berlin')::date <= ${filter.bis}::date`] : []),
  ];
  const where = bedingungen.length > 0 ? and(...bedingungen) : undefined;
  const aelter = filter.before ? and(where, lt(schema.abrufLaeufe.id, filter.before)) : where;
  const limit = Math.max(1, Math.min(filter.limit ?? 25, HOECHSTENS));
  const [zeilen, [zaehler], [letzter]] = await Promise.all([
    // Eine Zeile mehr, um „Mehr anzeigen“ ohne Blick auf den wachsenden Gesamtstand zu erkennen
    db
      .select()
      .from(schema.abrufLaeufe)
      .where(aelter)
      .orderBy(desc(schema.abrufLaeufe.id))
      .limit(limit + 1),
    db.select({ n: count() }).from(schema.abrufLaeufe).where(where),
    db
      .select({ anbieter: schema.abrufLaeufe.anbieter, ergebnis: schema.abrufLaeufe.ergebnis, gestartetAm: schema.abrufLaeufe.gestartetAm })
      .from(schema.abrufLaeufe)
      .orderBy(desc(schema.abrufLaeufe.id))
      .limit(1),
  ]);
  return { eintraege: zeilen.slice(0, limit), gesamt: zaehler?.n ?? 0, hatMehr: zeilen.length > limit, letzter: letzter ?? null };
}
