import { hashPassword } from "better-auth/crypto";
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { invitationHash } from "./anmeldung.ts";
import { withActor } from "./db/actor.ts";
import { db, schema, type Db, type Tx } from "./db/index.ts";
import { ssoOnly } from "./sso-policy.ts";
import { PASSWORT_LINK_UNGUELTIG, PASSWORT_MAX, PASSWORT_MIN } from "../lib/passwort.ts";

/*
 * Neues Passwort für einen eingeladenen Zugang über einen einmaligen Link eines Inhabers (#2300), nie für einen Inhaber.
 * Ein eigener Pfad wie die Einladung, nicht das Zurücksetzen von Better Auth: dessen /request-password-reset und /reset-password sind für den
 * Versand per E-Mail gebaut und öffneten ein „Passwort vergessen“ für jedes Konto. Erzeugen und Zurückziehen macht das
 * Modul zugang; Einlösen steht hier, weil es wie der Passwortwechsel (change-password.ts) neben Better Auth läuft.
 */

const body = z.object({
  token: z.string().min(1).max(200),
  password: z
    .string()
    .min(PASSWORT_MIN, `Das Passwort braucht mindestens ${PASSWORT_MIN} Zeichen.`)
    .max(PASSWORT_MAX, `Das Passwort darf höchstens ${PASSWORT_MAX} Zeichen lang sein.`),
});

/** Noch einlösbar: nicht eingelöst, nicht zurückgezogen, nicht abgelaufen, für einen ungesperrten Zugang, der kein Inhaber ist */
const usable = (token: string) =>
  and(
    eq(schema.passwordResetLinks.tokenHash, invitationHash(token)),
    isNull(schema.passwordResetLinks.redeemedAt),
    isNull(schema.passwordResetLinks.revokedAt),
    gt(schema.passwordResetLinks.expiresAt, sql`now()`),
    // Schließt auch reine SSO-Konten aus: Ohne lokale Rolle (NULL) ist der Vergleich nicht wahr
    ne(schema.user.role, "inhaber"),
    isNull(schema.user.lockedAt),
  );

/** Der Link zu `token` mit Konto und Frist, solange er einlösbar ist; sonst null */
export async function openPasswordLink(token: string, q: Db | Tx = db) {
  if (!token) return null;
  const [row] = await q
    .select({ id: schema.passwordResetLinks.id, userId: schema.user.id, email: schema.user.email, expiresAt: schema.passwordResetLinks.expiresAt })
    .from(schema.passwordResetLinks)
    .innerJoin(schema.user, eq(schema.user.id, schema.passwordResetLinks.userId))
    .where(usable(token));
  return row ?? null;
}

/**
 * Löst den Link ein und setzt das Passwort; false, wenn er nicht (mehr) gilt. In einer Transaktion: Link einlösen, Passwort
 * setzen, „Nur mit Passkey“ aus, alle Sitzungen beenden, Ereignis in password_changes. Passkeys und Authenticator bleiben.
 * Die Zeile des Kontos ist gesperrt, damit gleichzeitiges Sperren oder ein zweites Einlösen nacheinander zählen. Wird
 * gerade der Ersteller gesperrt, zieht das nur den Link zurück; deshalb zählt dessen Stand beim Einlösen noch einmal.
 */
export async function redeemPasswordLink(token: string, password: string): Promise<boolean> {
  if (ssoOnly()) return false;
  // Erst den Link prüfen, dann hashen: Ein falsches Token kostet so keine Rechenzeit für scrypt
  const link = await openPasswordLink(token);
  if (!link) return false;
  const hash = await hashPassword(password);
  return withActor(link.userId, async (tx) => {
    await tx.select({ id: schema.user.id }).from(schema.user).where(eq(schema.user.id, link.userId)).for("update");
    if (!(await openPasswordLink(token, tx))) return false;
    const redeemed = await tx
      .update(schema.passwordResetLinks)
      .set({ redeemedAt: sql`now()` })
      .where(and(eq(schema.passwordResetLinks.id, link.id), isNull(schema.passwordResetLinks.revokedAt)))
      .returning({ id: schema.passwordResetLinks.id });
    if (redeemed.length === 0) return false;
    await setCredentialPassword(tx, link.userId, hash);
    await tx.update(schema.user).set({ passwordLoginDisabledAt: null }).where(eq(schema.user.id, link.userId));
    await tx.delete(schema.session).where(eq(schema.session.userId, link.userId));
    await tx.insert(schema.passwordChanges).values({ userId: link.userId });
    return true;
  });
}

/** Passwort des Kontos wie Better Auth im Eintrag „credential“; jeder lokale Zugang hat ihn seit der Einladung */
async function setCredentialPassword(tx: Tx, userId: string, hash: string): Promise<void> {
  const updated = await tx
    .update(schema.account)
    .set({ password: hash, updatedAt: new Date() })
    .where(and(eq(schema.account.userId, userId), eq(schema.account.providerId, "credential")))
    .returning({ id: schema.account.id });
  // Nie still einlösen, ohne dass ein Passwort gilt; die Transaktion rollt zurück, der Link bleibt offen
  if (updated.length === 0) throw new Error("Zugang ohne Eintrag für das Passwort");
}

/** POST auf PASSWORT_LINK_PFAD mit `{ token, password }` von der Seite /passwort-neu/<token>, ohne Anmeldung; die Antwort sagt nur, ob es geklappt hat */
export async function passwordLinkRequest(request: Request): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (ssoOnly()) return Response.json({ message: "Im SSO-Modus gibt es in Haben kein Passwort." }, { status: 403, headers });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const message = parsed.error.issues.find((issue) => issue.path[0] === "password")?.message ?? "Ungültige Anfrage.";
    return Response.json({ message }, { status: 400, headers });
  }
  if (!(await redeemPasswordLink(parsed.data.token, parsed.data.password)))
    return Response.json({ message: PASSWORT_LINK_UNGUELTIG }, { status: 400, headers });
  return Response.json({ ok: true }, { headers });
}
