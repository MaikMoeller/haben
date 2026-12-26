// Fragen an einen Umsatz, bevor die Automatik ihn bucht (auto-zuordnung.ts, auto-ruecklastschrift.ts)

import { eq, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { db, schema } from "../../db/index.ts";

/**
 * Die IDs als ein Array-Parameter statt als Liste: Alle offenen Eingänge können mehr sein, als der Treiber Parameter je
 * Abfrage nimmt (65 533), wie in rechnungen/zahlungsstand.ts
 */
export const unter = (spalte: AnyPgColumn, ids: readonly string[]): SQL => sql`${spalte} = any(${sql.param([...ids])}::uuid[])`;

/** Ob der Umsatz eine Zuordnung hat, etwa aus einem gleichzeitigen Lauf (Import und stündlicher Lauf) oder von Hand */
export async function zugeordnet(transactionId: string): Promise<boolean> {
  const [zeile] = await db.select({ id: schema.allocations.id }).from(schema.allocations).where(eq(schema.allocations.transactionId, transactionId)).limit(1);
  return zeile !== undefined;
}
