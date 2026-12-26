import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import type { BankConnectionAccount } from "../../db/schema.ts";
import { verwaisteVormerkungenLoeschen } from "./vormerkungen.ts";

/* Ablauf einer Zustimmung bei Enable Banking und Stand des Abrufs je Konto (#2168) */

export const ABGELAUFEN = "Die Zustimmung ist abgelaufen. Bitte bei der Bank erneuern.";
export const abgelaufen = (validUntil: Date | null) => validUntil !== null && validUntil.getTime() <= Date.now();

/**
 * Schreibt den Stand des Abrufs je Konto in die Liste, wie sie jetzt gespeichert ist: Wählt die Person während des Abrufs
 * die Konten (#2168) oder übernimmt ein anderer Zugang eins, bleibt das erhalten. Läuft die Zustimmung dabei ab, gehen auch
 * ihre Vormerkungen (#1394).
 */
export async function abrufstandSchreiben(
  actor: string,
  id: string,
  stand: Map<string, Partial<BankConnectionAccount>>,
  values: Partial<typeof schema.bankConnections.$inferInsert>,
) {
  await withActor(actor, async (tx) => {
    const where = eq(schema.bankConnections.id, id);
    const [jetzt] = await tx.select({ accounts: schema.bankConnections.accounts }).from(schema.bankConnections).where(where).for("update");
    if (!jetzt) return;
    await tx
      .update(schema.bankConnections)
      .set({ ...values, accounts: jetzt.accounts.map((a) => ({ ...a, ...stand.get(a.uid) })) })
      .where(where);
    await verwaisteVormerkungenLoeschen(tx);
  });
}
