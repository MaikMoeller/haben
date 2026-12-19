import { describe, expect, it } from "vitest";
import { extractionBaseEndpoint, extractionEndpointError, extractionKeyError, extractionModelError } from "./extraction-providers.ts";

describe("Anbieter der KI-Auslesung im Formular", () => {
  it("prüft die Schlüsselform je Anbieter", () => {
    expect(extractionKeyError("anthropic", "sk-ant-x")).toBeNull();
    expect(extractionKeyError("anthropic", "sk-proj-x")).toContain("sk-ant-");
    expect(extractionKeyError("openai", "sk-proj-x")).toBeNull();
    expect(extractionKeyError("openai", "kein-schluessel")).toContain("sk-");
    expect(extractionKeyError("openrouter", "sk-or-v1-x")).toBeNull();
    expect(extractionKeyError("openrouter", "sk-proj-x")).toContain("sk-or-v1-");
    expect(extractionKeyError("ollama", "")).toBeNull();
    expect(extractionKeyError("ollama", "mit leer")).toContain("Leerzeichen");
    // Gespeicherter Schlüssel desselben Anbieters: leer lassen behält ihn
    expect(extractionKeyError("openai", "", true)).toBeNull();
    expect(extractionKeyError("openai", "", false)).toContain("Schlüssel eintragen");
  });

  it("Modell ist außer bei Anthropic Pflicht, Adresse nur beim eigenen Dienst", () => {
    expect(extractionModelError("anthropic", "")).toBeNull();
    expect(extractionModelError("ollama", "")).toContain("Modellnamen");
    expect(extractionModelError("openrouter", "mit leer")).toContain("Leerzeichen");
    expect(extractionEndpointError("ollama", "")).toContain("Ollama-Dienstes");
    expect(extractionEndpointError("ollama", "keine-adresse")).toContain("http://");
    expect(extractionEndpointError("ollama", "http://localhost:11434/v1")).toContain("lokales oder internes Netz");
    expect(extractionEndpointError("openai-compatible", "http://192.168.178.20:11434/v1")).toContain("lokales oder internes Netz");
    expect(extractionEndpointError("openai-compatible", "http://169.254.169.254/latest/meta-data")).toContain("lokales oder internes Netz");
    expect(extractionEndpointError("openai-compatible", "https://metadata.google.internal/computeMetadata")).toContain("lokales oder internes Netz");
    // Öffentliche Domains, die mit fc/fd/fe/ff beginnen, sind keine IPv6-Adressen
    for (const gast of ["https://februar.de/v1", "https://feast.ai/v1", "https://ffm.example.de/v1", "https://fc-ai.de/v1"]) {
      expect(extractionEndpointError("ollama", gast), gast).toBeNull();
    }
    expect(extractionEndpointError("openai-compatible", "")).toContain("Adresse");
    expect(extractionEndpointError("openai-compatible", "https://ki.example.de/v1")).toBeNull();
    expect(extractionEndpointError("ollama", "https://nutzer:passwort@ki.example.de/v1")).toContain("Zugangsdaten");
    expect(extractionEndpointError("ollama", "https://ki.example.de/v1?api_key=geheim")).toContain("Query");
  });

  it("kürzt die gespeicherte Adresse auf die Basisadresse für das Feld", () => {
    expect(extractionBaseEndpoint("https://ki.example.de/v1/chat/completions")).toBe("https://ki.example.de/v1");
    expect(extractionBaseEndpoint(null)).toBe("");
  });
});
