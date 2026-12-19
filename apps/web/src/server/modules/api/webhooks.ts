import type { z } from "zod";
import { hasScope, type TokenScope } from "../mcp/index.ts";
import { createWebhook, deleteWebhook, getWebhook, listWebhooks, testWebhook, WEBHOOK_EREIGNISSE, type WebhookOut } from "../webhooks/index.ts";
import { fail, noContent, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { webhookCreateSchema, type webhookOutSchema } from "./webhooks-schemas.ts";

/*
 * Webhooks über die REST-API (#3186), etwa für den Trigger-Node in n8n: Ein Token legt Webhooks an, liest und löscht nur
 * seine eigenen. Ein Ereignis darf es nur abonnieren, wenn es dessen Bereich lesen darf; wird es widerrufen oder läuft es
 * ab, stellt Haben seinen Webhooks nichts mehr zu.
 */

function webhookOut(webhook: WebhookOut): z.output<typeof webhookOutSchema> {
  const { id, url, events, description, enabled, zustellbar, createdAt } = webhook;
  return { id, url, events, description, enabled, deliverable: zustellbar, createdAt: createdAt.toISOString() };
}

export async function listWebhooksHandler(request: ApiRequest): Promise<ApiResult> {
  return ok({ data: (await listWebhooks(request.tokenId)).map(webhookOut) });
}

export async function getWebhookHandler(request: ApiRequest): Promise<ApiResult> {
  const webhook = await getWebhook(request.params.id!, request.tokenId);
  return webhook ? ok(webhookOut(webhook)) : notFound("Webhook nicht gefunden.");
}

export async function createWebhookHandler(request: ApiRequest): Promise<ApiResult> {
  const input = validate(webhookCreateSchema, request.body);
  if ("failure" in input) return input.failure;
  const fehlend = input.data.events.filter((event) => !hasScope(request.scopes, WEBHOOK_EREIGNISSE[event].recht as TokenScope));
  if (fehlend.length > 0) {
    const liste = fehlend.map((event) => `${event} (${WEBHOOK_EREIGNISSE[event].recht})`).join(", ");
    return fail("forbidden", `Diesem Token fehlt das Leserecht für: ${liste}. In Haben ein Token mit diesen Rechten anlegen.`);
  }
  const { webhook, secret } = await createWebhook(request.actor, input.data, request.tokenId);
  return ok({ ...webhookOut(webhook), secret }, 201, { Location: `/api/v1/webhooks/${webhook.id}` });
}

export async function deleteWebhookHandler(request: ApiRequest): Promise<ApiResult> {
  return (await deleteWebhook(request.actor, request.params.id!, request.tokenId)) ? noContent() : notFound("Webhook nicht gefunden.");
}

export async function testWebhookHandler(request: ApiRequest): Promise<ApiResult> {
  // Gleichzeitig gelöscht: auch dann 404
  const ergebnis = (await getWebhook(request.params.id!, request.tokenId)) && (await testWebhook(request.params.id!));
  if (!ergebnis) return notFound("Webhook nicht gefunden.");
  return ok(ergebnis.ok ? { ok: true, httpStatus: ergebnis.httpStatus, error: null } : { ok: false, httpStatus: ergebnis.httpStatus, error: ergebnis.error });
}

const SIGNATUR =
  "Jede Zustellung ist ein POST mit JSON `{ type, timestamp, data: { id, url } }` und den Headern webhook-id, webhook-timestamp und " +
  "webhook-signature nach Standard Webhooks (HMAC-SHA256 mit dem Secret). Das Objekt selbst liest der Empfänger unter data.url.";

export const WEBHOOK_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/webhooks",
    scope: "webhooks:verwalten",
    tag: "Webhooks",
    summary: "Eigene Webhooks auflisten",
    description: "Nur die Webhooks, die dieses Token angelegt hat; die in den Einstellungen angelegten sieht die API nicht.",
    responses: { 200: { schema: "WebhookList", description: "Die Webhooks des Tokens" } },
    handler: listWebhooksHandler,
  },
  {
    method: "POST",
    path: "/webhooks",
    scope: "webhooks:verwalten",
    tag: "Webhooks",
    summary: "Webhook anlegen",
    description: `Das Secret für die Signatur steht nur in dieser Antwort. ${SIGNATUR} Schlägt die Zustellung fehl, versucht Haben es gut 31 Stunden lang erneut.`,
    requestBody: "WebhookCreate",
    responses: { 201: { schema: "WebhookCreated", description: "Angelegt; Location zeigt auf den Webhook" } },
    errors: {
      403: "Dem Token fehlt das Leserecht für ein gewähltes Ereignis",
      422: "Schon 50 Webhooks angelegt oder die Adresse ist gesperrt (Link-Local, unbestimmt)",
    },
    handler: createWebhookHandler,
  },
  {
    method: "GET",
    path: "/webhooks/{id}",
    scope: "webhooks:verwalten",
    tag: "Webhooks",
    summary: "Webhook lesen",
    responses: { 200: { schema: "Webhook", description: "Der Webhook, ohne Secret" } },
    handler: getWebhookHandler,
  },
  {
    method: "DELETE",
    path: "/webhooks/{id}",
    scope: "webhooks:verwalten",
    tag: "Webhooks",
    summary: "Webhook löschen",
    description: "Noch nicht zugestellte Ereignisse verfallen mit ihm.",
    responses: { 204: { schema: null, description: "Gelöscht" } },
    handler: deleteWebhookHandler,
  },
  {
    method: "POST",
    path: "/webhooks/{id}/test",
    scope: "webhooks:verwalten",
    tag: "Webhooks",
    summary: "Testereignis senden",
    description: "Schickt sofort ein signiertes Ereignis vom Typ webhook.test, ohne Wiederholung, und gibt die Antwort des Empfängers zurück.",
    responses: { 200: { schema: "WebhookTestResult", description: "Ergebnis der Zustellung" } },
    handler: testWebhookHandler,
  },
];
