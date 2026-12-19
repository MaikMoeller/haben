import { z } from "zod";
import { EREIGNIS_ARTEN, webhookSchema as eingabe } from "../webhooks/index.ts";
import { requestSchemas, responseSchemas, timestamp } from "./schemas.ts";

/* Schemas der REST-API für Webhooks (#3186). Die Eingabe baut auf dem Schema des Moduls auf, damit API und Einstellungen gleich prüfen. */

const ereignisse = z.array(z.enum(EREIGNIS_ARTEN));

export const webhookCreateSchema = z
  .object({
    url: eingabe.shape.url.describe("Adresse, an die Haben die Ereignisse per POST schickt, mit http:// oder https://; auch eine Adresse im eigenen Netz"),
    events: eingabe.shape.events.describe("Ereignisse, die der Webhook bekommt; jedes nur mit dem Leserecht seines Bereichs, etwa rechnungen:lesen"),
    description: eingabe.shape.description.optional().describe("Wofür der Webhook ist, etwa der Name des Workflows; höchstens 200 Zeichen"),
  })
  .register(requestSchemas, { id: "WebhookCreate" });

export const webhookOutSchema = z
  .object({
    id: z.uuid(),
    url: z.string(),
    events: ereignisse,
    description: z.string(),
    enabled: z.boolean().describe("false: pausiert, etwa nach HTTP 410 des Empfängers; fortgesetzt wird in Haben"),
    deliverable: z
      .boolean()
      .describe(
        "true: Haben sendet jetzt an ihn. false auch bei enabled true, wenn Haben inzwischen unter einer anderen Adresse läuft als beim Anlegen; dann den Webhook löschen und neu anlegen",
      ),
    createdAt: timestamp,
  })
  .register(responseSchemas, { id: "Webhook" });

export const webhookCreatedSchema = webhookOutSchema
  .extend({
    secret: z.string().describe("Schlüssel für die Signatur (whsec_…), nur in dieser Antwort; Haben zeigt ihn nie wieder"),
  })
  .register(responseSchemas, { id: "WebhookCreated" });

export const webhookListSchema = z.object({ data: z.array(webhookOutSchema) }).register(responseSchemas, { id: "WebhookList" });

export const webhookTestSchema = z
  .object({
    ok: z.boolean().describe("true: der Empfänger antwortete mit 2xx"),
    httpStatus: z.number().int().nullable().describe("Status der Antwort; null, wenn keine kam"),
    error: z.string().nullable().describe("Grober Grund: Zeitüberschreitung, Nicht erreichbar, Gesperrte Adresse oder der HTTP-Status; null bei Erfolg"),
  })
  .register(responseSchemas, { id: "WebhookTestResult" });
