// Fragen an einen Umsatz, bevor die Automatik ihn bucht (auto-zuordnung.ts, auto-ruecklastschrift.ts)

import { INTERNAL_PROVIDERS } from "@haben/import";
import { and, eq, notInArray, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { db, schema } from "../../db/index.ts";

/**
 * Die IDs als ein Array-Parameter statt als Liste: Alle offenen Eingänge können mehr sein, als der Treiber Parameter je
 * Abfrage nimmt (65 533), wie in rechnungen/zahlungsstand.ts
 */
export const unter = (spalte: AnyPgColumn, ids: readonly string[]): SQL => sql`${spalte} = any(${sql.param([...ids])}::uuid[])`;

/**
 * Welche dieser Umsätze aus einer externen Quelle der REST-API kamen (externe-quellen.ts). Das Recht `bank:importieren`
 * liefert nur und bucht nichts; bucht die Automatik solche Umsätze, setzte jedes Token mit Nummer und Betrag einer Rechnung
 * sie auf bezahlt. Dazu zählt ein Umsatz, den eine Person nach einem Konflikt als weiteren übernommen hat
 * (import-konflikt.ts): Die Klärung legt ihn an, bestätigt aber keine Zuordnung. Die eigenen Abrufe von Haben
 * (`INTERNAL_PROVIDERS`) zählen nicht dazu. Eine Quelle liefert nur auf ihr eigenes Konto, das Konto steckt also im Umsatz.
 */
export async function ausExternerQuelle(umsatzIds: readonly string[]): Promise<Set<string>> {
  const m = schema.importMovements;
  const q = schema.importSources;
  const r = schema.importResolutions;
  const extern = notInArray(q.provider, [...INTERNAL_PROVIDERS]);
  const [geliefert, uebernommen] = await Promise.all([
    db
      .selectDistinct({ id: m.transactionId })
      .from(m)
      .innerJoin(q, eq(q.id, m.sourceId))
      .where(and(unter(m.transactionId, umsatzIds), extern)),
    db
      .selectDistinct({ id: r.transactionId })
      .from(r)
      .innerJoin(schema.importConflicts, eq(schema.importConflicts.id, r.conflictId))
      .innerJoin(m, eq(m.id, schema.importConflicts.movementId))
      .innerJoin(q, eq(q.id, m.sourceId))
      .where(and(unter(r.transactionId, umsatzIds), extern)),
  ]);
  return new Set([...geliefert, ...uebernommen].flatMap((row) => (row.id ? [row.id] : [])));
}

/** Ob der Umsatz eine Zuordnung hat, etwa aus einem gleichzeitigen Lauf (Import und stündlicher Lauf) oder von Hand */
export async function zugeordnet(transactionId: string): Promise<boolean> {
  const [zeile] = await db.select({ id: schema.allocations.id }).from(schema.allocations).where(eq(schema.allocations.transactionId, transactionId)).limit(1);
  return zeile !== undefined;
}
