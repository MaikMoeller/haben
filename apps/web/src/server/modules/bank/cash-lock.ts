import { sql } from "drizzle-orm";
import type { Tx } from "../../db/index.ts";

/**
 * Sperrt das Kassenbuch bis zum Ende der Transaktion. Wer auch Buchungen schreibt, sperrt die Kasse vorher: Jede
 * Änderung mit Audit-Eintrag nimmt die Sperre der Hash-Kette, in umgekehrter Reihenfolge blockierten sich zwei
 * Transaktionen gegenseitig.
 */
export async function lockCash(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.kasse'))`);
}
