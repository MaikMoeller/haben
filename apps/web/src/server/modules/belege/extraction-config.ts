import type { Env } from "../../env.ts";

/** Modell für Anthropic; unverändert gegenüber der Auslesung vor den Anbietern */
export const ANTHROPIC_MODEL = "claude-opus-5-5";

/**
 * Anbieter, deren Zugang in den Einstellungen liegen kann. OpenAI, OpenRouter und Ollama sprechen alle die
 * OpenAI-kompatible Schnittstelle; unterschieden werden sie nur durch Adresse und Vorgaben.
 */
export const STORED_PROVIDERS = ["anthropic", "openai", "openrouter", "ollama", "openai-compatible"] as const;
export type StoredProvider = (typeof STORED_PROVIDERS)[number];

/** Zugang aus Einstellungen › KI-Assistenten und API; der Schlüssel kommt entschlüsselt an, nie aus der Oberfläche zurück */
export interface StoredExtractionConfig {
  provider: StoredProvider;
  model: string | null;
  /** Basisadresse; leer heißt die Vorgabe des Anbieters */
  endpoint: string | null;
  /** Ollama und ein eigener Dienst dürfen ohne Schlüssel auskommen */
  apiKey: string | null;
}

/** Feste Adressen je Anbieter; leer heißt, der Anbieter braucht eine eigene (Ollama, eigener Dienst) */
const STORED_PROVIDER_ENDPOINTS: Record<StoredProvider, string | null> = {
  anthropic: null,
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  ollama: null,
  "openai-compatible": null,
};

export type ExtractionConfig =
  | { provider: "anthropic"; model: string; apiKey: string }
  | {
      provider: "openai-compatible";
      /** Welcher Anbieter hinter der OpenAI-kompatiblen Schnittstelle steht; nur bei Zugängen aus den Einstellungen */
      kind?: StoredProvider;
      model: string;
      /** Vollständige Adresse von /chat/completions */
      endpoint: string;
      apiKey: string | null;
      timeoutMs: number;
      maxPages: number;
      /** Bei PDFs: Text der Seiten und Bilder, nur Text (reines Textmodell) oder nur Bilder (#329) */
      input: ExtractionInput;
      /**
       * Zusätzliche Felder im Request-Body (EXTRACTION_EXTRA_BODY), etwa {"reasoning_effort":"none"} für ein Modell,
       * das sonst sein Antwortbudget mit Denken verbraucht. Leer = Body wie bisher.
       */
      extraBody: Record<string, unknown>;
    };

export type ExtractionInput = "text-und-bild" | "text" | "bild";

type ExtractionEnv = Pick<
  Env,
  | "ANTHROPIC_API_KEY"
  | "EXTRACTION_PROVIDER"
  | "EXTRACTION_BASE_URL"
  | "EXTRACTION_MODEL"
  | "EXTRACTION_API_KEY"
  | "EXTRACTION_TIMEOUT_SECONDS"
  | "EXTRACTION_MAX_PAGES"
  | "EXTRACTION_INPUT"
  | "EXTRACTION_EXTRA_BODY"
>;

/**
 * Der Zugang aus den Einstellungen gilt nur, wenn die Umgebung keinen Anbieter vorgibt. Wer per Umgebung
 * einen eigenen Dienst einrichtet, verlässt sich darauf, dass kein Beleg in die Cloud geht, auch wenn in der Datenbank
 * noch ein Schlüssel liegt.
 */
export function storedKeyApplies(env: ExtractionEnv): boolean {
  return !env.ANTHROPIC_API_KEY && !env.EXTRACTION_BASE_URL && !env.EXTRACTION_PROVIDER;
}

/**
 * Genau ein Anbieter oder keiner. Ist ein selbst betriebener Dienst eingerichtet, gilt nur er, auch wenn zusätzlich
 * ANTHROPIC_API_KEY gesetzt ist: Belege sollen dann den eigenen Server nie Richtung Cloud verlassen. `stored` ist der
 * Zugang aus den Einstellungen; er zählt nur nach storedKeyApplies. Ein einzelner String gilt als Anthropic-Schlüssel
 * (Format der Zeilen aus #2324).
 */
export function extractionConfig(env: ExtractionEnv, stored: StoredExtractionConfig | string | null = null): ExtractionConfig | null {
  if (storedKeyApplies(env))
    return stored ? storedConfig(env, typeof stored === "string" ? { provider: "anthropic", model: null, endpoint: null, apiKey: stored } : stored) : null;
  const provider = env.EXTRACTION_PROVIDER ?? (env.EXTRACTION_BASE_URL ? "openai-compatible" : "anthropic");
  if (provider === "anthropic") {
    return env.ANTHROPIC_API_KEY ? { provider, model: ANTHROPIC_MODEL, apiKey: env.ANTHROPIC_API_KEY } : null;
  }
  // env.ts lässt den Start ohne Basis-URL und Modell nicht zu; hier nur zur Sicherheit
  if (!env.EXTRACTION_BASE_URL || !env.EXTRACTION_MODEL) return null;
  return {
    provider,
    model: env.EXTRACTION_MODEL,
    endpoint: chatCompletionsUrl(env.EXTRACTION_BASE_URL),
    apiKey: env.EXTRACTION_API_KEY || null,
    timeoutMs: env.EXTRACTION_TIMEOUT_SECONDS * 1000,
    maxPages: env.EXTRACTION_MAX_PAGES,
    input: env.EXTRACTION_INPUT,
    extraBody: extraBodyJson(env.EXTRACTION_EXTRA_BODY),
  };
}

/** Zugang aus den Einstellungen in eine Konfiguration übersetzen; unvollständig heißt aus, nie ein anderer Anbieter */
function storedConfig(env: ExtractionEnv, stored: StoredExtractionConfig): ExtractionConfig | null {
  if (stored.provider === "anthropic") {
    return stored.apiKey ? { provider: "anthropic", model: ANTHROPIC_MODEL, apiKey: stored.apiKey } : null;
  }
  // OpenAI und OpenRouter verlangen einen Schlüssel; ohne ihn ist der Zugang unvollständig und die Auslesung aus
  if ((stored.provider === "openai" || stored.provider === "openrouter") && !stored.apiKey) return null;
  const vorgabe = STORED_PROVIDER_ENDPOINTS[stored.provider];
  // OpenAI und OpenRouter haben eine feste Adresse; nur Ollama und ein eigener Dienst nehmen eine eigene
  const endpoint = stored.provider === "openai" || stored.provider === "openrouter" ? vorgabe : (stored.endpoint ?? vorgabe);
  const model = stored.model?.trim();
  if (!endpoint || !model) return null;
  return {
    provider: "openai-compatible",
    kind: stored.provider,
    model,
    endpoint: chatCompletionsUrl(endpoint),
    apiKey: stored.apiKey,
    timeoutMs: env.EXTRACTION_TIMEOUT_SECONDS * 1000,
    maxPages: env.EXTRACTION_MAX_PAGES,
    input: env.EXTRACTION_INPUT,
    // Zusatzfelder gelten nur für die Umgebung; ein Zugang aus den Einstellungen braucht sie nicht
    extraBody: {},
  };
}

/** EXTRACTION_EXTRA_BODY als Objekt; env.ts hat beim Start schon geprüft, dass es ein JSON-Objekt ist */
export function extraBodyJson(value: string | undefined): Record<string, unknown> {
  if (!value?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

/** „http://ollama:11434/v1“ → „http://ollama:11434/v1/chat/completions“; eine vollständige Adresse bleibt, wie sie ist */
export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/chat/completions") ? path : `${path}/chat/completions`;
  return url.toString();
}

/** Adresse für Anzeige und Meldungen: ohne Zugangsdaten und Query, die Schlüssel enthalten könnten */
export function publicEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  return `${url.origin}${url.pathname}`;
}

/** Was Einstellungen › KI-Assistenten und API über die Auslesung zeigt; nie den Schlüssel selbst */
export interface ExtractionSettings {
  provider: ExtractionConfig["provider"] | null;
  /** Bei einem Zugang aus den Einstellungen: welcher Anbieter dahintersteht (OpenAI, OpenRouter, Ollama …) */
  providerKind?: StoredProvider;
  /** Woher die Auslesung kommt: Umgebungsvariablen oder der Schlüssel aus den Einstellungen */
  source: "umgebung" | "einstellungen" | null;
  /** Der Zugang lässt sich in der Oberfläche eintragen, weil die Umgebung keinen Anbieter vorgibt */
  keyEditable: boolean;
  model: string | null;
  endpoint: string | null;
  keySet: boolean;
  maxPages: number | null;
  timeoutSeconds: number | null;
  /** Nur beim eigenen Dienst: was bei PDFs an ihn geht */
  input?: ExtractionInput;
}

export function extractionSettings(config: ExtractionConfig | null, keyEditable = false): ExtractionSettings {
  const herkunft = { source: config ? (keyEditable ? "einstellungen" : "umgebung") : null, keyEditable } as const;
  if (!config) return { provider: null, ...herkunft, model: null, endpoint: null, keySet: false, maxPages: null, timeoutSeconds: null };
  if (config.provider === "anthropic") {
    return { provider: config.provider, ...herkunft, model: config.model, endpoint: null, keySet: true, maxPages: null, timeoutSeconds: null };
  }
  return {
    provider: config.provider,
    ...(config.kind ? { providerKind: config.kind } : {}),
    ...herkunft,
    model: config.model,
    endpoint: publicEndpoint(config.endpoint),
    keySet: config.apiKey !== null,
    maxPages: config.maxPages,
    timeoutSeconds: config.timeoutMs / 1000,
    input: config.input,
  };
}
