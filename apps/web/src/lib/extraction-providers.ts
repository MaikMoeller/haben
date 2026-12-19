/**
 * Anbieter der KI-Auslesung, die sich in den Einstellungen einrichten lassen. OpenAI, OpenRouter, Ollama und ein eigener
 * Dienst sprechen alle die OpenAI-kompatible Schnittstelle; sie unterscheiden sich in Adresse, Vorgaben und Schlüsselform.
 * Die Liste gilt in der Oberfläche; der Server prüft dieselben Formen in extraction-key.ts.
 */
export type ExtractionProvider = "anthropic" | "openai" | "openrouter" | "ollama" | "openai-compatible";

export interface ExtractionProviderSpec {
  label: string;
  /** Vorgabe der Adresse; leer heißt, der Anbieter hat keine */
  endpoint: string;
  /** Feste Adresse, die das Formular nicht zeigt */
  endpointFixed: boolean;
  keyRequired: boolean;
  keyLabel: string;
  keyHint: string;
  keyPlaceholder: string;
  keyPattern?: RegExp;
  keyError?: string;
  modelHint?: string;
  modelPlaceholder?: string;
}

export const EXTRACTION_PROVIDERS: Record<ExtractionProvider, ExtractionProviderSpec> = {
  anthropic: {
    label: "Anthropic (Claude, Cloud)",
    endpoint: "",
    endpointFixed: true,
    keyRequired: true,
    keyLabel: "Anthropic-API-Schlüssel",
    keyHint: "Aus der Anthropic Console. Haben speichert ihn verschlüsselt und zeigt ihn nicht wieder an; die Kosten rechnet Anthropic mit dir ab.",
    keyPlaceholder: "sk-ant-…",
    keyPattern: /^sk-ant-[A-Za-z0-9_-]+$/,
    keyError: "Ein Schlüssel der Anthropic-API beginnt mit sk-ant- und hat keine Leerzeichen.",
  },
  openai: {
    label: "OpenAI (Cloud)",
    endpoint: "https://api.openai.com/v1",
    endpointFixed: true,
    keyRequired: true,
    keyLabel: "OpenAI-API-Schlüssel",
    keyHint: "Aus der OpenAI-Plattform. Die Kosten rechnet OpenAI mit dir ab; das Modell muss Bilder lesen können.",
    keyPlaceholder: "sk-…",
    keyPattern: /^sk-[A-Za-z0-9_-]+$/,
    keyError: "Ein Schlüssel der OpenAI-API beginnt mit sk- und hat keine Leerzeichen.",
    modelHint: "Modellname wie in der OpenAI-Modellliste, etwa gpt-5.2 oder gpt-4.1-mini.",
    modelPlaceholder: "z. B. gpt-5.2",
  },
  openrouter: {
    label: "OpenRouter (Cloud)",
    endpoint: "https://openrouter.ai/api/v1",
    endpointFixed: true,
    keyRequired: true,
    keyLabel: "OpenRouter-API-Schlüssel",
    keyHint: "Aus den OpenRouter-Einstellungen. Die Kosten rechnet OpenRouter mit dir ab; das Modell muss Bilder lesen können.",
    keyPlaceholder: "sk-or-v1-…",
    keyPattern: /^sk-or-v1-[A-Za-z0-9_-]+$/,
    keyError: "Ein Schlüssel von OpenRouter beginnt mit sk-or-v1- und hat keine Leerzeichen.",
    modelHint: "Modellname wie in der Modellliste von OpenRouter, mit Bildeingabe, etwa qwen/qwen2.5-vl-72b-instruct.",
    modelPlaceholder: "z. B. qwen/qwen2.5-vl-72b-instruct",
  },
  ollama: {
    label: "Ollama (selbst betrieben)",
    endpoint: "",
    endpointFixed: false,
    keyRequired: false,
    keyLabel: "Schlüssel (meist keiner)",
    keyHint: "Ollama verlangt normalerweise keinen Schlüssel. Nur wenn ein Proxy davor einen verlangt, trägst du ihn hier ein.",
    keyPlaceholder: "leer lassen, wenn keiner nötig ist",
    modelHint:
      "Vision-Modell aus Ollama, etwa qwen2.5vl:7b. Hier nur eine öffentlich erreichbare Adresse; lokales Ollama auf dem Server richtest du über EXTRACTION_BASE_URL ein.",
    modelPlaceholder: "z. B. qwen2.5vl:7b",
  },
  "openai-compatible": {
    label: "Eigener Dienst (OpenAI-kompatibel)",
    endpoint: "",
    endpointFixed: false,
    keyRequired: false,
    keyLabel: "Schlüssel (optional)",
    keyHint: "Nur wenn der Dienst einen verlangt; Haben schickt sonst keinen. Der Schlüssel steht nie in der Oberfläche oder im Log.",
    keyPlaceholder: "leer lassen, wenn keiner nötig ist",
    modelHint: "Modellname des Dienstes, mit Bildeingabe. Ein reines Textmodell liest nur die Textschicht, keine Scans.",
    modelPlaceholder: "z. B. qwen2.5vl:7b",
  },
};

export const EXTRACTION_PROVIDER_ORDER: ExtractionProvider[] = ["anthropic", "openai", "openrouter", "ollama", "openai-compatible"];

/** Anzeigename eines Anbieters; die Umgebung kennt nur die beiden Schnittstellen */
export function extractionProviderLabel(kind: string): string {
  return EXTRACTION_PROVIDERS[kind as ExtractionProvider]?.label ?? "Eigener Dienst (OpenAI-kompatibel)";
}

/** Wie extraction-key.ts › storedExtractionSchema, damit der Fehler am Feld steht statt nach dem Absenden */
export function extractionKeyError(provider: ExtractionProvider, key: string, keepExisting = false): string | null {
  const value = key.trim();
  const spec = EXTRACTION_PROVIDERS[provider];
  if (!value) return spec.keyRequired && !keepExisting ? "Bitte den Schlüssel eintragen." : null;
  if (/\s/.test(value)) return "Ein Schlüssel enthält keine Leerzeichen.";
  if (spec.keyPattern && !spec.keyPattern.test(value)) return spec.keyError ?? null;
  return null;
}

export function extractionModelError(provider: ExtractionProvider, model: string): string | null {
  const value = model.trim();
  if (provider === "anthropic") return null;
  if (!value) return "Bitte den Modellnamen eintragen.";
  return /\s/.test(value) ? "Ein Modellname enthält keine Leerzeichen." : null;
}

export function extractionEndpointError(provider: ExtractionProvider, endpoint: string): string | null {
  const value = endpoint.trim();
  if ((provider === "ollama" || provider === "openai-compatible") && !value) {
    return provider === "ollama" ? "Bitte die Adresse des Ollama-Dienstes eintragen." : "Bitte die Adresse des Dienstes eintragen.";
  }
  if (!value) return null;
  if (!/^https?:\/\/\S+$/.test(value)) return "Bitte eine vollständige Adresse mit http:// oder https:// eintragen.";
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) {
      return "Die Adresse enthält keine Zugangsdaten, keine Query und kein Fragment; den Schlüssel trägst du im Schlüsselfeld ein.";
    }
    if (blockedHostLiteral(url.hostname)) return "Die Adresse zeigt auf ein lokales oder internes Netz. Bitte eine öffentlich erreichbare Adresse eintragen.";
  } catch {
    return "Bitte eine vollständige Adresse mit http:// oder https:// eintragen.";
  }
  return null;
}

/** Wie der Server nur die Adresse selbst: lokale Namen, Metadaten-Hosts und private IP-Literale */
function blockedHostLiteral(hostname: string): boolean {
  const host = hostname
    .replace(/^\[|\]$/g, "")
    .toLowerCase()
    .replace(/\.+$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (["metadata.google.internal", "metadata.goog", "instance-data"].includes(host)) return true;
  if (host.includes(":") && (host === "::" || host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || /^ff/.test(host))) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Gespeicherte Adresse für das Formular: ohne /chat/completions, weil das Feld die Basisadresse erwartet */
export function extractionBaseEndpoint(endpoint: string | null): string {
  return endpoint?.replace(/\/chat\/completions$/, "") ?? "";
}
