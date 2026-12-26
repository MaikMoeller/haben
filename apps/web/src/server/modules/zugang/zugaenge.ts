import { and, asc, desc, eq, isNotNull, isNull, max, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "../../db/index.ts";
import { disableResponsibleTokens } from "../../token-responsibility.ts";
import { lockInvitedAccount, lockLocalAccount, withManagement, ZugangError } from "./verwaltung.ts";

/*
 * Zugänge verwalten: wer Haben nutzen darf, mit welcher Rolle, wann zuletzt angemeldet. Inhaber sperren und entfernen jeden
 * anderen Zugang, auch einen anderen Inhaber (#3937). Den eigenen nicht, so bleibt immer ein aktiver Inhaber; dasselbe hält
 * der Trigger haben_letzter_inhaber an der App vorbei.
 */

const lastLogins = () =>
  db
    .select({ userId: schema.userLogins.userId, at: max(schema.userLogins.at).as("last_at") })
    .from(schema.userLogins)
    .groupBy(schema.userLogins.userId)
    .as("last_login");

/** Standardmodus: alle Konten mit lokaler Rolle, Sperre und letzter Anmeldung; Inhaber zuerst. Reine SSO-Konten nicht. */
export async function listAccounts() {
  const lastLogin = lastLogins();
  return db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      role: schema.user.role,
      lockedAt: schema.user.lockedAt,
      passwordLoginDisabledAt: schema.user.passwordLoginDisabledAt,
      createdAt: schema.user.createdAt,
      lastLoginAt: lastLogin.at,
    })
    .from(schema.user)
    .leftJoin(lastLogin, eq(lastLogin.userId, schema.user.id))
    .where(isNotNull(schema.user.role))
    .orderBy(sql`${schema.user.role} <> 'inhaber'`, asc(schema.user.createdAt));
}

/**
 * SSO-Modus: die Konten, die sich bei diesem Issuer schon angemeldet haben, mit der zuletzt bestätigten Rolle (leer nach
 * einer Abweisung) und dem Zeitpunkt der letzten Prüfung. Kein Abbild des Anbieter-Verzeichnisses.
 */
export async function listSsoAccounts(issuer: string) {
  const lastLogin = lastLogins();
  return db
    .select({
      id: schema.user.id,
      name: schema.user.name,
      email: schema.user.email,
      role: schema.ssoRoles.role,
      confirmedAt: schema.ssoRoles.confirmedAt,
      lastLoginAt: lastLogin.at,
    })
    .from(schema.ssoRoles)
    .innerJoin(schema.user, eq(schema.user.id, schema.ssoRoles.userId))
    .leftJoin(lastLogin, eq(lastLogin.userId, schema.user.id))
    .where(eq(schema.ssoRoles.issuer, issuer))
    .orderBy(sql`${schema.ssoRoles.role} is distinct from 'inhaber'`, asc(schema.user.name));
}

/**
 * Beendet, was ein Zugang über seine Sitzungen hinaus öffnet: den Link für sein neues Passwort (Thomas, #2300: Wer sperrt,
 * weil der Link in falsche Hände geraten ist, muss nicht daran denken) und, was er als Inhaber in der Hand hat: seine
 * Tokens wie beim Entzug der Gruppe im SSO-Modus sowie die Einladungen und Links, die er erzeugt hat und deren Adresse er kennt.
 */
async function revokeEntrances(tx: Tx, actor: string, userId: string) {
  const { invitations, passwordResetLinks: links } = schema;
  const openInvitations = and(eq(invitations.createdBy, userId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt));
  const openLinks = and(or(eq(links.userId, userId), eq(links.createdBy, userId)), isNull(links.redeemedAt), isNull(links.revokedAt));
  // Alle Zeilen vor dem ersten Schreiben sperren: Ein gleichzeitiges Einlösen hält seine Zeile und wartet auf das Audit-Log
  await tx.select({ id: invitations.id }).from(invitations).where(openInvitations).for("update");
  await tx.select({ id: links.id }).from(links).where(openLinks).for("update");
  await disableResponsibleTokens(tx, userId, actor);
  await tx.update(invitations).set({ revokedAt: sql`now()` }).where(openInvitations);
  await tx.update(links).set({ revokedAt: sql`now()` }).where(openLinks);
}

/** Ein anderer Zugang als der eigene, für Sperren und Entfernen */
async function lockOtherAccount(tx: Tx, actor: string, userId: string) {
  if (userId === actor) throw new ZugangError("Den eigenen Zugang kannst du nicht sperren oder entfernen; das macht ein anderer Inhaber.");
  await lockLocalAccount(tx, userId);
}

/** Sperrt einen Zugang: keine neue Anmeldung, laufende Sitzungen enden sofort. Tokens bleiben auch nach dem Freigeben deaktiviert. */
export async function lockAccount(actor: string, userId: string): Promise<void> {
  await withManagement(actor, async (tx) => {
    await lockOtherAccount(tx, actor, userId);
    await revokeEntrances(tx, actor, userId);
    await tx.update(schema.user).set({ lockedAt: new Date() }).where(eq(schema.user.id, userId));
    await tx.delete(schema.session).where(eq(schema.session.userId, userId));
  });
}

export async function unlockAccount(actor: string, userId: string): Promise<void> {
  await withManagement(actor, async (tx) => {
    await lockLocalAccount(tx, userId);
    await tx.update(schema.user).set({ lockedAt: null }).where(eq(schema.user.id, userId));
  });
}

/**
 * Notausgang für eingeladene Zugänge (#2280): Ein Inhaber lässt die Anmeldung mit Passwort wieder zu, etwa nach einem
 * verlorenen Gerät oder einem Umzug auf eine andere Domain. Den Schalter eines Inhabers setzt nur local-owner.ts zurück.
 */
export async function allowPasswordLogin(actor: string, userId: string): Promise<void> {
  await withManagement(actor, async (tx) => {
    await lockInvitedAccount(tx, userId, "Den Schalter eines Inhabers setzt nur der Betreiber mit local-owner.ts zurück.");
    await tx.update(schema.user).set({ passwordLoginDisabledAt: null }).where(eq(schema.user.id, userId));
  });
}

/**
 * Entfernt einen Zugang mit Passwort, Passkeys und Sitzungen. Name, E-Mail und Rolle bleiben im Audit-Log (Trigger auf
 * „user“), ebenso die Anmeldungen; so bleibt jeder frühere Eintrag dieses Akteurs zuzuordnen.
 */
export async function removeAccount(actor: string, userId: string): Promise<void> {
  await withManagement(actor, async (tx) => {
    await lockOtherAccount(tx, actor, userId);
    await revokeEntrances(tx, actor, userId);
    await tx.delete(schema.user).where(eq(schema.user.id, userId));
  });
}

/** Die letzten Anmeldungen eines Kontos, neueste zuerst */
export async function recentLogins(userId: string, limit = 2) {
  return db
    .select({ at: schema.userLogins.at, method: schema.userLogins.method })
    .from(schema.userLogins)
    .where(eq(schema.userLogins.userId, userId))
    .orderBy(desc(schema.userLogins.at), desc(schema.userLogins.id))
    .limit(limit);
}
