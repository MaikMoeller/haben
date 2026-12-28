import { bankverbindungenAusIban, compactIban } from "@haben/core";
import { and, eq, sql } from "drizzle-orm";
import { schema, type Tx } from "../../db/index.ts";
import { melden } from "../webhooks/index.ts";

/**
 * Trägt die IBAN aus der ersten zugeordneten Zahlung in einen Kontakt ein, der noch gar keine Bankverbindung hat, auch keine
 * deaktivierte (#915): Eine weitere kommt nie still dazu. False, wenn der Kontakt inzwischen eine hat. In der Transaktion des
 * Aufrufers. Die Version erhöht wie bei jeder Änderung der Trigger.
 */
export async function setContactIbanIfEmpty(tx: Tx, id: string, iban: string): Promise<boolean> {
  const updated = await tx
    .update(schema.contacts)
    .set({ iban: compactIban(iban), bankverbindungen: bankverbindungenAusIban(iban, []) ?? [] })
    .where(and(eq(schema.contacts.id, id), eq(schema.contacts.iban, ""), sql`${schema.contacts.bankverbindungen} = '[]'`))
    .returning({ id: schema.contacts.id });
  if (updated.length === 0) return false;
  await melden(tx, "kontakt.geaendert", id);
  return true;
}
