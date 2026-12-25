import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";

/**
 * Adresse des ersten ungesperrten Inhabers: Bei mehreren (#3937) bleibt es der, der Haben eingerichtet hat, bis er gesperrt
 * oder entfernt ist. Im SSO-Modus keine: Die gespeicherte Adresse folgt Änderungen beim Anbieter nicht (oidc.ts,
 * overrideUserInfo). Auch dort keine lokale Rolle nutzen.
 */
export async function localOwnerEmail() {
  if (env().OIDC_ONLY) return null;
  const [owner] = await db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(and(eq(schema.user.role, "inhaber"), isNull(schema.user.lockedAt)))
    .orderBy(asc(schema.user.createdAt), asc(schema.user.id))
    .limit(1);
  return z.email().safeParse(owner?.email).data ?? null;
}
