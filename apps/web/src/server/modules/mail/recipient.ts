import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";

/**
 * Nur das ungesperrte lokale Inhaberkonto ist eindeutig. SSO kennt mehrere Inhaber und die gespeicherte
 * Adresse folgt Änderungen beim Anbieter nicht (oidc.ts, overrideUserInfo). Auch dort keine lokale Rolle nutzen.
 */
export async function localOwnerEmail() {
  if (env().OIDC_ONLY) return null;
  const [owner] = await db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(and(eq(schema.user.role, "inhaber"), isNull(schema.user.lockedAt)));
  return z.email().safeParse(owner?.email).data ?? null;
}
