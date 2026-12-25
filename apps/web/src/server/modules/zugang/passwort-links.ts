import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { invitationHash } from "../../anmeldung.ts";
import { db, schema } from "../../db/index.ts";
import { lockInvitedAccount, withManagement, ZugangError } from "./verwaltung.ts";

/*
 * Link für ein neues Passwort (#2300): Ein Inhaber erzeugt ihn für einen eingeladenen Zugang, etwa der Steuerberatung, die
 * damit ihr Passwort neu setzt, wenn sie es vergessen hat. Für Inhaber nicht: Sonst meldete sich einer als der andere an.
 * Einlösen steht in server/passwort-link.ts neben dem Passwortwechsel.
 */

/** Wie die Einladung drei Tage: genug für die Kanzlei, kurz genug, dass ein vergessener Link nicht lange offen liegt */
export const PASSWORT_LINK_GUELTIG_STUNDEN = 72;

/** Offen heißt hier: weder eingelöst noch zurückgezogen, ob abgelaufen oder nicht; davon gibt es je Zugang höchstens einen */
const offen = and(isNull(schema.passwordResetLinks.redeemedAt), isNull(schema.passwordResetLinks.revokedAt));

/**
 * Legt einen Link für einen ungesperrten eingeladenen Zugang an und zieht einen offenen zurück. Das Token kommt nur in
 * dieser Antwort vor; gespeichert ist sein SHA-256.
 */
export async function createPasswordLink(actor: string, userId: string, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PASSWORT_LINK_GUELTIG_STUNDEN * 3_600_000);
  await withManagement(actor, async (tx) => {
    const { locked } = await lockInvitedAccount(tx, userId, "Das Passwort eines Inhabers lässt sich so nicht neu setzen.");
    if (locked) throw new ZugangError("Gib den Zugang zuerst frei; ein gesperrter Zugang meldet sich nicht an.");
    await tx
      .update(schema.passwordResetLinks)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(schema.passwordResetLinks.userId, userId), offen));
    await tx.insert(schema.passwordResetLinks).values({ tokenHash: invitationHash(token), userId, createdBy: actor, expiresAt });
  });
  return { token, expiresAt };
}

/**
 * Zieht den offenen Link eines Zugangs zurück; er gilt danach nicht mehr. Die Zeile des Kontos ist gesperrt wie beim
 * Erzeugen und Einlösen: Läuft das Einlösen gerade, wartet das Zurückziehen und findet den Link danach eingelöst.
 */
export async function revokePasswordLink(actor: string, userId: string): Promise<void> {
  const rows = await withManagement(actor, async (tx) => {
    await lockInvitedAccount(tx, userId, "Inhaber haben keinen Link für ein neues Passwort.");
    return tx
      .update(schema.passwordResetLinks)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(schema.passwordResetLinks.userId, userId), offen))
      .returning({ id: schema.passwordResetLinks.id });
  });
  if (rows.length === 0) throw new ZugangError("Der Link ist schon eingelöst oder zurückgezogen.");
}

/** Die noch einlösbaren Links je Zugang mit Frist, für die Liste der Zugänge; ohne Hash */
export async function openPasswordLinks(now = new Date()) {
  return db
    .select({ userId: schema.passwordResetLinks.userId, expiresAt: schema.passwordResetLinks.expiresAt })
    .from(schema.passwordResetLinks)
    .where(and(offen, gt(schema.passwordResetLinks.expiresAt, now)));
}
