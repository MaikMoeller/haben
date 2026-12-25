import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireFreshLogin } from "../frische-anmeldung.ts";
import {
  createWebhook,
  deleteWebhook,
  EREIGNIS_ARTEN,
  listWebhooks,
  mitAufgegebenen,
  mitDetail,
  retryWebhook,
  setWebhookEnabled,
  testWebhook,
  WEBHOOK_EREIGNISSE,
  webhookLog,
  webhookSchema,
} from "../modules/webhooks/index.ts";
import { authMiddleware } from "../middleware.ts";

const id = z.object({ id: z.uuid() });

/** Einstellungen → KI-Assistenten und API: Webhooks, die wählbaren Ereignisse und die letzten Zustellungen */
export const getWebhookSettings = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const [webhooks, log, aufgegeben] = await Promise.all([listWebhooks(), webhookLog(), mitAufgegebenen()]);
    return {
      webhooks,
      log,
      aufgegeben,
      ereignisse: EREIGNIS_ARTEN.map((art) => ({ id: art, label: WEBHOOK_EREIGNISSE[art].label, gruppe: WEBHOOK_EREIGNISSE[art].gruppe })),
    };
  });

/** Neuer Webhook; das Secret kommt nur in dieser Antwort vor */
export const createWebhookFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(webhookSchema)
  .handler(async ({ data, context }) => {
    requireFreshLogin(context.user.signedInAt, "Neue Webhooks erstellst du");
    const { webhook, secret } = await createWebhook(context.user.id, data);
    return { url: webhook.url, secret };
  });

export const setWebhookEnabledFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(id.extend({ enabled: z.boolean() }))
  .handler(async ({ data, context }) => {
    await setWebhookEnabled(context.user.id, data.id, data.enabled);
    return { ok: true };
  });

export const deleteWebhookFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(id)
  .handler(async ({ data, context }) => ({ ok: await deleteWebhook(context.user.id, data.id) }));

export const retryWebhookFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(id)
  .handler(async ({ data, context }) => ({ erneut: await retryWebhook(context.user.id, data.id) }));

/**
 * Testereignis sofort senden; das Ergebnis zeigt die Karte, ins Protokoll geht es nicht. Mit Ursache, anders als die REST-API:
 * Hier fragt nur der Inhaber, der den Server betreibt und sie zur Fehlersuche braucht.
 */
export const testWebhookFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(id)
  .handler(async ({ data }) => {
    const ergebnis = await testWebhook(data.id);
    if (!ergebnis) return { ok: false, text: "Webhook nicht gefunden." };
    return ergebnis.ok ? { ok: true, text: `Zugestellt (HTTP ${ergebnis.httpStatus}).` } : { ok: false, text: `Nicht zugestellt: ${mitDetail(ergebnis)}` };
  });
