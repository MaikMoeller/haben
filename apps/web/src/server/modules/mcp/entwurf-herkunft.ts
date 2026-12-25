import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { type ExternalReference, KI_ASSISTENT_QUELLE } from "../rechnungen/index.ts";

/*
 * Herkunft eines Entwurfs vom KI-Assistenten (#3885). Sie steht in der externen Referenz: die Quelle KI_ASSISTENT_QUELLE, die
 * kein anderer Weg vergibt, und davor in der Kennung die ID des Zugangs. Darüber legt derselbe Aufruf nichts doppelt an,
 * und ändern darf ein Zugang nur, was er selbst angelegt hat (modules/api/ki-entwuerfe.ts).
 */

type StoredReference = { [Key in keyof ExternalReference]: ExternalReference[Key] | null };

export const assistantReference = (tokenId: string, kennung: string): ExternalReference => ({
  externalSource: KI_ASSISTENT_QUELLE,
  externalId: `${tokenId}:${kennung}`,
});

const assistantTokenId = ({ externalSource, externalId }: StoredReference) =>
  externalSource === KI_ASSISTENT_QUELLE ? (externalId?.split(":", 1)[0] ?? null) : null;

export const createdByAssistant = (reference: StoredReference, tokenId: string) => assistantTokenId(reference) === tokenId;

/** Name des Assistenten, der den Beleg angelegt hat, für den Hinweis im Editor; null bei jeder anderen Herkunft */
export async function assistantName(reference: StoredReference): Promise<string | null> {
  const tokenId = assistantTokenId(reference);
  if (!tokenId) return null;
  const [token] = await db.select({ name: schema.mcpTokens.name }).from(schema.mcpTokens).where(eq(schema.mcpTokens.id, tokenId));
  return token?.name ?? null;
}
