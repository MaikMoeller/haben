import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { decrypt, encrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { EREIGNIS_ARTEN, WEBHOOK_EREIGNISSE, type WebhookEreignis } from "./arten.ts";
import { neuesSecret } from "./signatur.ts";
import { hostOf, zielAufloesen } from "./ziel.ts";
import { anstossen, habenUrl, senden, zustellbar, type Ergebnis } from "./zustellen.ts";

/*
 * Webhooks anlegen, pausieren, löschen und ihr Protokoll lesen, aus den Einstellungen und über die REST-API. Das Secret
 * gibt es nur in der Antwort auf das Anlegen; gespeichert ist es verschlüsselt.
 */

export class WebhookError extends UserError {}

export const MAX_WEBHOOKS = 50;

const adresse = z
  .string()
  .trim()
  .min(1, "Adresse fehlt")
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.hash;
    } catch {
      return false;
    }
  }, "Eine vollständige Adresse mit http:// oder https://, ohne Zugangsdaten und ohne #");

export const webhookSchema = z.object({
  url: adresse,
  events: z
    .array(z.enum(EREIGNIS_ARTEN))
    .min(1, "Mindestens ein Ereignis wählen")
    .transform((events) => [...new Set(events)]),
  description: z.string().trim().max(200).default(""),
});

export type WebhookInput = z.input<typeof webhookSchema>;

export interface WebhookOut {
  id: string;
  url: string;
  events: WebhookEreignis[];
  description: string;
  enabled: boolean;
  /** Name des API-Tokens, das ihn angelegt hat; null: in den Einstellungen angelegt */
  token: string | null;
  /** Bekommt jetzt Meldungen: eingeschaltet, Zugang an, sein Token gültig und unter dieser Adresse von Haben angelegt */
  zustellbar: boolean;
  /** Angelegt, als Haben unter einer anderen Adresse lief, etwa in einer Kopie aus dem Backup; Fortsetzen gibt ihn hier frei */
  andereAdresse: boolean;
  createdAt: Date;
}

export async function createWebhook(actor: string, input: WebhookInput, tokenId: string | null = null): Promise<{ webhook: WebhookOut; secret: string }> {
  const daten = webhookSchema.parse(input);
  // Ein Name, der (noch) nicht auflöst, bleibt erlaubt: Vor jedem Senden prüft Haben erneut
  const ziel = await zielAufloesen(hostOf(new URL(daten.url))).catch(() => null);
  if (ziel && "gesperrt" in ziel)
    throw new WebhookError("Die Adresse ist gesperrt: Sie zeigt auf eine Link-Local- oder unbestimmte Adresse wie 169.254.169.254 oder 0.0.0.0.");
  const secret = neuesSecret();
  const id = await withActor(actor, async (tx) => {
    // Je Token gezählt, damit ein Token nicht die Plätze der anderen belegt; die Sperre hält die Grenze bei gleichzeitigem Anlegen
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.webhooks.anlegen'))`);
    const [{ anzahl } = { anzahl: 0 }] = await tx
      .select({ anzahl: sql<number>`count(*)::int` })
      .from(schema.webhooks)
      .where(tokenId ? eq(schema.webhooks.tokenId, tokenId) : isNull(schema.webhooks.tokenId));
    if (anzahl >= MAX_WEBHOOKS) throw new WebhookError(`Höchstens ${MAX_WEBHOOKS} Webhooks ${tokenId ? "je Token" : "aus den Einstellungen"}.`);
    const [row] = await tx
      .insert(schema.webhooks)
      .values({
        url: daten.url,
        events: daten.events,
        description: daten.description,
        ciphertext: encrypt(new TextEncoder().encode(secret)),
        tokenId,
        habenUrl: habenUrl(),
      })
      .returning({ id: schema.webhooks.id });
    return row!.id;
  });
  return { webhook: (await getWebhook(id))!, secret };
}

const auswahl = async () => ({
  id: schema.webhooks.id,
  url: schema.webhooks.url,
  events: schema.webhooks.events,
  description: schema.webhooks.description,
  enabled: schema.webhooks.enabled,
  token: schema.mcpTokens.name,
  zustellbar: sql<boolean>`(${await zustellbar(db)})`,
  andereAdresse: sql<boolean>`${schema.webhooks.habenUrl} <> ${habenUrl()}`,
  createdAt: schema.webhooks.createdAt,
});

function aus(row: { events: string[] } & Omit<WebhookOut, "events">): WebhookOut {
  return { ...row, events: row.events.filter((event): event is WebhookEreignis => event in WEBHOOK_EREIGNISSE) };
}

/** Alle Webhooks; mit `tokenId` nur die, die dieses Token angelegt hat */
export async function listWebhooks(tokenId?: string): Promise<WebhookOut[]> {
  const rows = await db
    .select(await auswahl())
    .from(schema.webhooks)
    .leftJoin(schema.mcpTokens, eq(schema.mcpTokens.id, schema.webhooks.tokenId))
    .where(tokenId ? eq(schema.webhooks.tokenId, tokenId) : undefined)
    .orderBy(schema.webhooks.createdAt);
  return rows.map(aus);
}

export async function getWebhook(id: string, tokenId?: string): Promise<WebhookOut | null> {
  const [row] = await db
    .select(await auswahl())
    .from(schema.webhooks)
    .leftJoin(schema.mcpTokens, eq(schema.mcpTokens.id, schema.webhooks.tokenId))
    .where(and(eq(schema.webhooks.id, id), tokenId ? eq(schema.webhooks.tokenId, tokenId) : undefined));
  return row ? aus(row) : null;
}

/** Löscht den Webhook samt offener Zustellungen; mit `tokenId` nur einen, den dieses Token angelegt hat */
export async function deleteWebhook(actor: string, id: string, tokenId?: string): Promise<boolean> {
  const geloescht = await withActor(actor, async (tx) => {
    // melden sperrt Webhooks erst nach der Hash-Kette; Löschen nimmt sie in derselben Reihenfolge, sonst verklemmt es sich mit einer Buchung
    await tx.execute(sql`select haben_lock_audit_chain()`);
    return tx
      .delete(schema.webhooks)
      .where(and(eq(schema.webhooks.id, id), tokenId ? eq(schema.webhooks.tokenId, tokenId) : undefined))
      .returning({ id: schema.webhooks.id });
  });
  return geloescht.length > 0;
}

/**
 * Pausieren oder fortsetzen; pausiert bleiben Zustellungen liegen und gehen nach dem Fortsetzen hinaus. Fortsetzen bindet
 * den Webhook an die heutige Adresse von Haben, auch nach einem Umzug auf eine neue Adresse
 */
export async function setWebhookEnabled(actor: string, id: string, enabled: boolean): Promise<void> {
  const neu = enabled ? { enabled, habenUrl: habenUrl() } : { enabled };
  await withActor(actor, async (tx) => {
    // Erst die Hash-Kette, dann die Zeile: dieselbe Reihenfolge wie deleteWebhook, sonst verklemmen sich beide
    await tx.execute(sql`select haben_lock_audit_chain()`);
    await tx
      .update(schema.webhooks)
      .set({ ...neu, updatedAt: new Date() })
      .where(eq(schema.webhooks.id, id));
  });
  if (enabled) anstossen();
}

/** Aufgegebene Zustellungen eines Webhooks noch einmal versuchen */
export async function retryWebhook(actor: string, id: string): Promise<number> {
  const d = schema.webhookDeliveries;
  const zeilen = await withActor(actor, (tx) =>
    tx
      .update(d)
      .set({ status: "offen", attempts: 0, nextAttemptAt: new Date(), claimedUntil: null })
      .where(and(eq(d.webhookId, id), eq(d.status, "aufgegeben")))
      .returning({ id: d.id }),
  );
  if (zeilen.length) anstossen();
  return zeilen.length;
}

/**
 * Sendet ein Testereignis sofort und ohne Wiederholung; das Ergebnis geht an den Aufrufer, nicht ins Protokoll. Ein Webhook
 * einer anderen Adresse sendet auch keinen Test, wie beim Zustellen.
 */
export async function testWebhook(id: string): Promise<Ergebnis | null> {
  const [webhook] = await db
    .select({ url: schema.webhooks.url, ciphertext: schema.webhooks.ciphertext, habenUrl: schema.webhooks.habenUrl })
    .from(schema.webhooks)
    .where(eq(schema.webhooks.id, id));
  if (!webhook) return null;
  if (webhook.habenUrl !== habenUrl()) return { ok: false, httpStatus: null, error: "Angelegt unter einer anderen Adresse von Haben; erst fortsetzen" };
  const body = JSON.stringify({ type: "webhook.test", timestamp: new Date().toISOString(), data: { id } });
  return senden(webhook.url, decrypt(webhook.ciphertext).toString("utf8"), randomUUID(), body);
}

/** Webhooks mit aufgegebenen Zustellungen, auch älteren als im Protokoll der Einstellungen, für „Erneut senden“ */
export async function mitAufgegebenen(): Promise<string[]> {
  const d = schema.webhookDeliveries;
  const rows = await db.selectDistinct({ id: d.webhookId }).from(d).where(eq(d.status, "aufgegeben"));
  return rows.map((r) => r.id);
}

/** Letzte Zustellungen aller Webhooks für die Einstellungen */
export async function webhookLog(limit = 50) {
  const d = schema.webhookDeliveries;
  return db
    .select({
      id: d.id,
      webhookId: d.webhookId,
      url: schema.webhooks.url,
      type: d.type,
      status: d.status,
      attempts: d.attempts,
      httpStatus: d.httpStatus,
      error: d.error,
      occurredAt: d.occurredAt,
      nextAttemptAt: d.nextAttemptAt,
      deliveredAt: d.deliveredAt,
    })
    .from(d)
    .innerJoin(schema.webhooks, eq(schema.webhooks.id, d.webhookId))
    .orderBy(desc(d.occurredAt))
    .limit(limit);
}
