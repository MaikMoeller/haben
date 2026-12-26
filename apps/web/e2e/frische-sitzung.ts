import { testClient } from "../src/server/test-db-client.ts";
import { type Durchlauf, databaseUrlFuer } from "./durchlaeufe.ts";

/**
 * Als hätte man sich gerade angemeldet: Einladen, Tokens anlegen und neue Ziele für Daten eintragen geht nur fünf Minuten lang
 * (server/frische-anmeldung.ts), die gemeinsame Sitzung eines Durchlaufs ist meist älter.
 */
export async function sitzungAuffrischen(durchlauf?: Durchlauf): Promise<void> {
  const sql = testClient(databaseUrlFuer(durchlauf), { max: 1 });
  await sql`update session set created_at = now()`;
  await sql.end();
}
