import { eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { freshLogin, requireFreshLogin } from "../../frische-anmeldung.ts";
import { ssoOnly } from "../../sso-policy.ts";
import { lockTokenResponsibility } from "../../token-responsibility.ts";

/*
 * Gemeinsamer Rahmen für alles, was Inhaber an Zugängen, Einladungen und Links ändern: nur im Standardmodus, eine Änderung
 * nach der anderen und nur, solange der Handelnde selbst noch aktiver Inhaber ist (#3937).
 */

export class ZugangError extends UserError {}

/** Einladen, Sperren, Freigeben und Entfernen gibt es nur im Standardmodus; im SSO-Modus entscheidet der Anbieter */
export function requireLocalManagement(): void {
  if (ssoOnly()) throw new ZugangError("Im SSO-Modus werden Zugänge beim OIDC-Anbieter verwaltet, nicht in Haben.");
}

/**
 * Transaktion für eine Änderung an Zugängen. Die Middleware prüft die Sitzung davor; hier zählt der Stand nach der Sperre,
 * damit ein gerade gesperrter Inhaber nicht noch schnell jemanden einlädt oder sperrt. Die Sperre nimmt auch der Trigger
 * user_inhaber_sperre. Reihenfolge überall: diese Sperre, dann die der Tokens, dann Zeilen, dann das erste Schreiben, das
 * das Audit-Log bis zum Ende hält.
 */
export async function withManagement<T>(actor: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  requireLocalManagement();
  return withActor(actor, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('haben:inhaber', 0))`);
    const [acting] = await tx.select({ role: schema.user.role, lockedAt: schema.user.lockedAt }).from(schema.user).where(eq(schema.user.id, actor));
    if (acting?.role !== "inhaber" || acting.lockedAt) throw new ZugangError("Zugänge verwaltet nur ein aktiver Inhaber.");
    return work(tx);
  });
}

/**
 * Einen Inhaber sperren, freigeben oder entfernen darf nur, wer sich gerade angemeldet hat: Der Schritt gibt oder nimmt alle
 * Rechte der Instanz. Die Rolle eines Kontos ändert sich nie (Trigger user_role_fixed), deshalb reicht der
 * Blick vor der Transaktion.
 */
export async function requireFreshForOwner(signedInAt: Date, userId: string): Promise<void> {
  if (freshLogin(signedInAt)) return;
  const [row] = await db.select({ role: schema.user.role }).from(schema.user).where(eq(schema.user.id, userId));
  if (row?.role === "inhaber") requireFreshLogin(signedInAt, "Zugänge von Inhabern änderst du");
}

/** Ein Zugang mit lokaler Rolle; seine Tokens und seine Zeile bleiben bis zum Ende der Transaktion gesperrt */
export async function lockLocalAccount(tx: Tx, userId: string) {
  await lockTokenResponsibility(tx, userId);
  const [row] = await tx.select({ role: schema.user.role, lockedAt: schema.user.lockedAt }).from(schema.user).where(eq(schema.user.id, userId)).for("update");
  if (!row?.role) throw new ZugangError("Diesen Zugang gibt es nicht.");
  return { role: row.role, locked: row.lockedAt !== null };
}

/** Wie lockLocalAccount für alles, was einem Inhaber verwehrt bleibt: Sein Passwort setzt nur der Betreiber neu */
export async function lockInvitedAccount(tx: Tx, userId: string, inhaber: string) {
  const account = await lockLocalAccount(tx, userId);
  if (account.role === "inhaber") throw new ZugangError(inhaber);
  return account;
}
