import { eq } from "drizzle-orm";
import { z } from "zod";
import { decrypt, encrypt } from "../../crypto.ts";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { env } from "../../env.ts";
import { UserError } from "../../errors.ts";
import { endpointBlockedReason } from "./extraction-endpunkt.ts";
import { STORED_PROVIDERS, type StoredExtractionConfig } from "./extraction-config.ts";

/*
 * Zugang der KI-Auslesung aus Einstellungen › KI-Assistenten und API, für Instanzen ohne Zugriff auf die
 * Umgebungsvariablen (gehostet, NAS-Oberflächen). Anthropic, OpenAI, OpenRouter, Ollama und ein eigener
 * OpenAI-kompatibler Dienst teilen sich eine Zeile; ob er gilt, entscheidet extraction-config.ts › storedKeyApplies.
 */

const KEY_MAX = 500;

/** Schlüssel der Anthropic-API beginnen mit sk-ant- (so legt die Anthropic Console sie an); geprüft wird nur die Form */
export const anthropicKeySchema = z
  .string()
  .trim()
  .regex(/^sk-ant-[A-Za-z0-9_-]+$/, "Ein Schlüssel der Anthropic-API beginnt mit sk-ant- und hat keine Leerzeichen.")
  .max(KEY_MAX);

/** OpenAI: sk-…, auch die längeren Formen sk-proj-… und sk-svcacct-… */
export const openAiKeySchema = z
  .string()
  .trim()
  .regex(/^sk-[A-Za-z0-9_-]+$/, "Ein Schlüssel der OpenAI-API beginnt mit sk- und hat keine Leerzeichen.")
  .max(KEY_MAX);

/** OpenRouter: alle Schlüssel beginnen mit sk-or-v1- */
export const openRouterKeySchema = z
  .string()
  .trim()
  .regex(/^sk-or-v1-[A-Za-z0-9_-]+$/, "Ein Schlüssel von OpenRouter beginnt mit sk-or-v1- und hat keine Leerzeichen.")
  .max(KEY_MAX);

/** Ollama und ein eigener Dienst dürfen ohne Schlüssel laufen; wenn einer gesetzt ist, nur ohne Leerzeichen */
const optionalKeySchema = z
  .string()
  .trim()
  .max(KEY_MAX, `Ein Schlüssel hat höchstens ${KEY_MAX} Zeichen.`)
  .refine((value) => value === "" || !/\s/.test(value), "Ein Schlüssel enthält keine Leerzeichen.");

/** Modellname wie in der Modellliste des Anbieters, etwa qwen2.5vl:7b oder qwen/qwen2.5-vl-72b-instruct */
const modelSchema = z
  .string()
  .trim()
  .min(1, "Bitte den Modellnamen eintragen.")
  .max(200, "Ein Modellname hat höchstens 200 Zeichen.")
  .refine((value) => !/\s/.test(value), "Ein Modellname enthält keine Leerzeichen.");

/** Nur http(s) ohne Zugangsdaten, Query oder Fragment: solche Adressen landen im Klartext im Audit-Log */
function httpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const endpointSchema = z
  .string()
  .trim()
  .max(KEY_MAX, `Eine Adresse hat höchstens ${KEY_MAX} Zeichen.`)
  .refine((value) => httpUrl(value) !== null, "Bitte eine vollständige Adresse mit http:// oder https:// eintragen.")
  .refine((value) => {
    const url = httpUrl(value);
    return !url || (!url.username && !url.password && !url.search && !url.hash);
  }, "Die Adresse enthält keine Zugangsdaten, keine Query und kein Fragment; den Schlüssel trägst du im Schlüsselfeld ein.")
  .refine((value) => {
    const url = httpUrl(value);
    return !url || endpointBlockedReason(url, env().BETTER_AUTH_URL) === null;
  }, "Die Adresse zeigt auf ein lokales oder internes Netz. Bitte eine öffentlich erreichbare Adresse eintragen.");

const inputSchema = z.object({
  provider: z.enum(STORED_PROVIDERS),
  model: z.string().trim().max(200).nullish(),
  endpoint: z.string().trim().max(KEY_MAX).nullish(),
  apiKey: z.string().trim().max(KEY_MAX).nullish(),
});

/**
 * Ein Zugang für die Auslesung. Der Anbieter bestimmt, was Pflicht ist: Anthropic braucht den Schlüssel, OpenAI und
 * OpenRouter Schlüssel und Modell, Ollama Modell (und auf Wunsch eine Adresse), ein eigener Dienst Modell und Adresse.
 * Ist ein Schlüssel Pflicht, prüft Haben seine Form; sonst gilt er als gesetzt, sobald etwas eingetragen ist.
 */
export const storedExtractionSchema = inputSchema.superRefine((value, ctx) => {
  const issue = (path: "apiKey" | "model" | "endpoint", message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const key = value.apiKey ?? "";
  const model = value.model ?? "";
  const endpoint = value.endpoint ?? "";

  if (value.provider === "anthropic") {
    if (key) {
      const parsed = anthropicKeySchema.safeParse(key);
      if (!parsed.success) issue("apiKey", parsed.error.issues[0]!.message);
    }
    return;
  }

  const parsedModel = modelSchema.safeParse(model);
  if (!parsedModel.success) issue("model", parsedModel.error.issues[0]!.message);

  if (value.provider === "openai") {
    if (key) {
      const parsed = openAiKeySchema.safeParse(key);
      if (!parsed.success) issue("apiKey", parsed.error.issues[0]!.message);
    }
    return;
  }
  if (value.provider === "openrouter") {
    if (key) {
      const parsed = openRouterKeySchema.safeParse(key);
      if (!parsed.success) issue("apiKey", parsed.error.issues[0]!.message);
    }
    return;
  }

  // Ollama und ein eigener Dienst: ohne Schlüssel erlaubt, mit Schlüssel beliebige Form ohne Leerzeichen
  const parsedKey = optionalKeySchema.safeParse(key);
  if (!parsedKey.success) issue("apiKey", parsedKey.error.issues[0]!.message);

  if ((value.provider === "ollama" || value.provider === "openai-compatible") && !endpoint) {
    issue("endpoint", value.provider === "ollama" ? "Bitte die Adresse des Ollama-Dienstes eintragen." : "Bitte die Adresse des Dienstes eintragen.");
    return;
  }
  if (endpoint) {
    const parsed = endpointSchema.safeParse(endpoint);
    if (!parsed.success) issue("endpoint", parsed.error.issues[0]!.message);
  }
});

export type StoredExtractionInput = z.input<typeof storedExtractionSchema>;

/** Entschlüsselt den Schlüssel; null heißt, das Chiffrat passt nicht zu diesem HABEN_ENCRYPTION_KEY */
function decryptKey(ciphertext: Uint8Array): string | null {
  try {
    return new TextDecoder().decode(decrypt(ciphertext));
  } catch {
    return null;
  }
}

/** Formfehler in die Zeile übersetzen, die in der Datenbank steht; leere Felder werden zu null */
function normalize(value: z.output<typeof storedExtractionSchema>): StoredExtractionConfig {
  const key = value.apiKey?.trim() || null;
  if (value.provider === "anthropic") return { provider: value.provider, model: null, endpoint: null, apiKey: key };
  // OpenAI und OpenRouter haben eine feste Adresse; eine mitgeschickte gilt nicht und darf nicht ins Protokoll
  const fest = value.provider === "openai" || value.provider === "openrouter";
  return {
    provider: value.provider,
    model: value.model?.trim() || null,
    endpoint: fest ? null : value.endpoint?.trim() || null,
    apiKey: key,
  };
}

export async function loadExtractionKey(): Promise<StoredExtractionConfig | null> {
  const [row] = await db
    .select({
      provider: schema.extractionKey.provider,
      model: schema.extractionKey.model,
      endpoint: schema.extractionKey.endpoint,
      ciphertext: schema.extractionKey.ciphertext,
    })
    .from(schema.extractionKey)
    .where(eq(schema.extractionKey.id, 1));
  if (!row) return null;
  const apiKey = row.ciphertext ? decryptKey(row.ciphertext) : null;
  // Mit einem anderen HABEN_ENCRYPTION_KEY verschlüsselt: gilt als nicht hinterlegt, der Inhaber trägt ihn neu ein
  if (row.ciphertext && apiKey === null) return null;
  // Zeilen aus #2324 kennen nur Anthropic; ein unbekannter Wert zählt ebenfalls als Anthropic
  const provider = STORED_PROVIDERS.find((name) => name === row.provider) ?? "anthropic";
  return { provider, model: row.model, endpoint: row.endpoint, apiKey };
}

/** Speichert den Zugang; ein einzelner String gilt weiter als Anthropic-Schlüssel (Aufrufe und Tests aus #2324) */
export async function saveExtractionKey(actor: string, input: string | StoredExtractionInput): Promise<void> {
  const base =
    typeof input === "string"
      ? normalize({ provider: "anthropic", model: null, endpoint: null, apiKey: anthropicKeySchema.parse(input) })
      : normalize(storedExtractionSchema.parse(input));
  // Ein leer gelassenes Schlüsselfeld behält den gespeicherten Schlüssel desselben Anbieters; löschen geht über Entfernen
  const existing = base.apiKey ? null : await loadExtractionKey();
  const parsed = !base.apiKey && existing?.provider === base.provider && existing.apiKey ? { ...base, apiKey: existing.apiKey } : base;
  if (!parsed.apiKey && (parsed.provider === "anthropic" || parsed.provider === "openai" || parsed.provider === "openrouter")) {
    throw new UserError("Bitte den Schlüssel eintragen.");
  }
  const values = {
    provider: parsed.provider,
    model: parsed.model,
    endpoint: parsed.endpoint,
    ciphertext: parsed.apiKey ? encrypt(new TextEncoder().encode(parsed.apiKey)) : null,
    updatedAt: new Date(),
  };
  await withActor(actor, (tx) =>
    tx
      .insert(schema.extractionKey)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: schema.extractionKey.id, set: values }),
  );
}

export async function deleteExtractionKey(actor: string): Promise<void> {
  await withActor(actor, (tx) => tx.delete(schema.extractionKey).where(eq(schema.extractionKey.id, 1)));
}
