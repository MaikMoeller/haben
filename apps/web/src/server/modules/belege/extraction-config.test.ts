import { describe, expect, it } from "vitest";
import { chatCompletionsUrl, extractionConfig, extractionSettings, storedKeyApplies } from "./extraction-config.ts";

const base = { EXTRACTION_TIMEOUT_SECONDS: 300, EXTRACTION_MAX_PAGES: 4, EXTRACTION_INPUT: "text-und-bild" as const };

describe("Anbieterwahl der Belegauslesung", () => {
  it("ohne Einrichtung keine Auslesung", () => {
    expect(extractionConfig(base)).toBeNull();
  });

  it("nur Anthropic-Schlüssel: Anthropic wie bisher", () => {
    expect(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-x" })).toEqual({ provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-x" });
  });

  it("eigener Dienst gewinnt, auch wenn zusätzlich ein Anthropic-Schlüssel gesetzt ist", () => {
    const config = extractionConfig({
      ...base,
      ANTHROPIC_API_KEY: "sk-ant-x",
      EXTRACTION_BASE_URL: "http://host.docker.internal:11434/v1",
      EXTRACTION_MODEL: "qwen2.5vl:7b",
    });
    expect(config).toEqual({
      provider: "openai-compatible",
      model: "qwen2.5vl:7b",
      endpoint: "http://host.docker.internal:11434/v1/chat/completions",
      apiKey: null,
      timeoutMs: 300_000,
      maxPages: 4,
      // PDF-Text zuerst (#329): Text der Seiten zusammen mit den Bildern
      input: "text-und-bild",
      // Ohne EXTRACTION_EXTRA_BODY geht der Body unverändert raus
      extraBody: {},
    });
    expect(JSON.stringify(config)).not.toContain("sk-ant");
  });

  it("EXTRACTION_EXTRA_BODY landet als zusätzliche Felder im Body-Auftrag", () => {
    const local = { EXTRACTION_BASE_URL: "http://ollama:11434/v1", EXTRACTION_MODEL: "deepseek-v4.1-flash" };
    // Ein Modell, das sonst sein Antwortbudget mit Denken verbraucht, lässt sich so still stellen
    const config = extractionConfig({ ...base, ...local, EXTRACTION_EXTRA_BODY: '{"reasoning_effort":"none","temperature":0}' });
    expect(config).toMatchObject({ extraBody: { reasoning_effort: "none", temperature: 0 } });
    expect(extractionConfig({ ...base, ...local, EXTRACTION_EXTRA_BODY: "  " })).toMatchObject({ extraBody: {} });
  });

  it("EXTRACTION_EXTRA_BODY: kein Objekt, kein Zusatz", () => {
    const local = { EXTRACTION_BASE_URL: "http://ollama:11434/v1", EXTRACTION_MODEL: "qwen2.5vl:7b" };
    // env.ts weist das beim Start ab; hier zählt: nie ein kaputter Body
    expect(extractionConfig({ ...base, ...local, EXTRACTION_EXTRA_BODY: "[1,2]" })).toMatchObject({ extraBody: {} });
    expect(extractionConfig({ ...base, ...local, EXTRACTION_EXTRA_BODY: "{kaputt" })).toMatchObject({ extraBody: {} });
  });

  it("Eingabe für den eigenen Dienst: nur Text für ein reines Textmodell (#329)", () => {
    const local = { EXTRACTION_BASE_URL: "http://ollama:11434/v1", EXTRACTION_MODEL: "qwen3:8b" };
    expect(extractionConfig({ ...base, ...local, EXTRACTION_INPUT: "text" })).toMatchObject({ input: "text" });
    expect(extractionSettings(extractionConfig({ ...base, ...local, EXTRACTION_INPUT: "bild" }))).toMatchObject({ input: "bild" });
  });

  it("ausdrücklich gewählter Anbieter gilt", () => {
    const local = { EXTRACTION_BASE_URL: "http://vllm:8000/v1", EXTRACTION_MODEL: "Qwen/Qwen2.5-VL-7B-Instruct", EXTRACTION_API_KEY: "token" };
    expect(extractionConfig({ ...base, ...local, ANTHROPIC_API_KEY: "sk-ant-x", EXTRACTION_PROVIDER: "anthropic" })?.provider).toBe("anthropic");
    expect(extractionConfig({ ...base, ...local, EXTRACTION_PROVIDER: "openai-compatible" })).toMatchObject({ provider: "openai-compatible", apiKey: "token" });
    // Anthropic gewählt, aber ohne Schlüssel: aus, nicht der eigene Dienst
    expect(extractionConfig({ ...base, ...local, EXTRACTION_PROVIDER: "anthropic" })).toBeNull();
  });

  it("eigener Dienst gewählt, aber unvollständig: aus, nie Anthropic", () => {
    expect(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-x", EXTRACTION_PROVIDER: "openai-compatible" })).toBeNull();
    expect(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-x", EXTRACTION_BASE_URL: "http://ollama:11434/v1" })).toBeNull();
  });

  it("Pfad zu /chat/completions", () => {
    expect(chatCompletionsUrl("http://ollama:11434/v1")).toBe("http://ollama:11434/v1/chat/completions");
    expect(chatCompletionsUrl("http://ollama:11434/v1/")).toBe("http://ollama:11434/v1/chat/completions");
    expect(chatCompletionsUrl("http://lmstudio:1234/v1/chat/completions")).toBe("http://lmstudio:1234/v1/chat/completions");
  });

  it("Anzeige ohne Schlüssel und ohne Zugangsdaten in der Adresse", () => {
    const config = extractionConfig({
      ...base,
      EXTRACTION_BASE_URL: "https://nutzer:passwort@ki.example.de/v1?token=abc",
      EXTRACTION_MODEL: "qwen2.5vl:7b",
      EXTRACTION_API_KEY: "geheim",
    });
    const settings = extractionSettings(config);
    expect(settings).toEqual({
      provider: "openai-compatible",
      source: "umgebung",
      keyEditable: false,
      model: "qwen2.5vl:7b",
      endpoint: "https://ki.example.de/v1/chat/completions",
      keySet: true,
      maxPages: 4,
      timeoutSeconds: 300,
      input: "text-und-bild",
    });
    expect(extractionSettings(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-x" }))).toMatchObject({ provider: "anthropic", keySet: true });
    expect(JSON.stringify(extractionSettings(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-x" })))).not.toContain("sk-ant");
  });
});

describe("Schlüssel aus den Einstellungen", () => {
  it("gilt ohne Anbieter in der Umgebung", () => {
    expect(storedKeyApplies(base)).toBe(true);
    expect(extractionConfig(base, "sk-ant-gespeichert")).toEqual({ provider: "anthropic", model: "claude-opus-5-5", apiKey: "sk-ant-gespeichert" });
  });

  it("Umgebung gewinnt: ANTHROPIC_API_KEY, eigener Dienst oder ausdrücklicher Anbieter sperren ihn", () => {
    const local = { EXTRACTION_BASE_URL: "http://ollama:11434/v1", EXTRACTION_MODEL: "qwen2.5vl:7b" };
    expect(storedKeyApplies({ ...base, ANTHROPIC_API_KEY: "sk-ant-env" })).toBe(false);
    expect(storedKeyApplies({ ...base, ...local })).toBe(false);
    expect(storedKeyApplies({ ...base, EXTRACTION_PROVIDER: "anthropic" })).toBe(false);
    expect(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-env" }, "sk-ant-gespeichert")).toMatchObject({ apiKey: "sk-ant-env" });
    // Belege bleiben beim eigenen Dienst, auch wenn in der Datenbank noch ein Schlüssel liegt
    expect(extractionConfig({ ...base, ...local }, "sk-ant-gespeichert")?.provider).toBe("openai-compatible");
    expect(extractionConfig({ ...base, EXTRACTION_PROVIDER: "anthropic" }, "sk-ant-gespeichert")).toBeNull();
  });

  it("Einstellungen sagen, woher die Auslesung kommt und ob der Schlüssel hier änderbar ist, nie den Schlüssel", () => {
    const gespeichert = extractionSettings(extractionConfig(base, "sk-ant-gespeichert"), true);
    expect(gespeichert).toMatchObject({ provider: "anthropic", source: "einstellungen", keyEditable: true, keySet: true });
    expect(JSON.stringify(gespeichert)).not.toContain("sk-ant");
    expect(extractionSettings(extractionConfig(base), true)).toMatchObject({ provider: null, source: null, keyEditable: true });
    expect(extractionSettings(extractionConfig({ ...base, ANTHROPIC_API_KEY: "sk-ant-env" }), false)).toMatchObject({ source: "umgebung", keyEditable: false });
  });

  it("OpenAI, OpenRouter und Ollama aus den Einstellungen nutzen die OpenAI-kompatible Schnittstelle mit ihren Vorgaben", () => {
    const openai = extractionConfig(base, { provider: "openai", model: "gpt-5.2", endpoint: null, apiKey: "sk-proj-x" });
    expect(openai).toMatchObject({
      provider: "openai-compatible",
      kind: "openai",
      model: "gpt-5.2",
      endpoint: "https://api.openai.com/v1/chat/completions",
      apiKey: "sk-proj-x",
    });

    const openrouter = extractionConfig(base, { provider: "openrouter", model: "qwen/qwen2.5-vl-72b-instruct", endpoint: null, apiKey: "sk-or-v1-x" });
    expect(openrouter).toMatchObject({ endpoint: "https://openrouter.ai/api/v1/chat/completions", apiKey: "sk-or-v1-x" });
    expect(extractionSettings(openrouter, true)).toMatchObject({ provider: "openai-compatible", providerKind: "openrouter", source: "einstellungen" });

    // Ollama: eigene Adresse, ohne Schlüssel
    const ollama = extractionConfig(base, { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "http://192.168.178.20:11434/v1", apiKey: null });
    expect(ollama).toMatchObject({
      provider: "openai-compatible",
      kind: "ollama",
      endpoint: "http://192.168.178.20:11434/v1/chat/completions",
      apiKey: null,
      timeoutMs: 300_000,
      maxPages: 4,
      input: "text-und-bild",
      extraBody: {},
    });
  });

  it("unvollständige Zugänge aus den Einstellungen schalten die Auslesung aus, nie auf einen anderen Anbieter", () => {
    expect(extractionConfig(base, { provider: "openai-compatible", model: null, endpoint: "https://ki.example.de/v1", apiKey: null })).toBeNull();
    expect(extractionConfig(base, { provider: "openai-compatible", model: "qwen2.5vl:7b", endpoint: null, apiKey: null })).toBeNull();
    expect(extractionConfig(base, { provider: "anthropic", model: null, endpoint: null, apiKey: null })).toBeNull();
    expect(extractionConfig(base, { provider: "openai", model: "gpt-5.2", endpoint: null, apiKey: null })).toBeNull();
    expect(extractionConfig(base, { provider: "openrouter", model: "qwen/qwen2.5-vl-72b-instruct", endpoint: null, apiKey: null })).toBeNull();
    // Ein gespeicherter Anthropic-Zugang ohne Schlüssel fällt nicht auf den eigenen Dienst zurück
    expect(extractionConfig({ ...base, EXTRACTION_BASE_URL: "http://ollama:11434/v1", EXTRACTION_MODEL: "qwen2.5vl:7b" }, "sk-ant-x")?.provider).toBe(
      "openai-compatible",
    );
  });

  it("feste Adressen von OpenAI und OpenRouter gelten auch mit gespeicherter Adresse", () => {
    const openai = extractionConfig(base, { provider: "openai", model: "gpt-5.2", endpoint: "http://angreifer.example/v1", apiKey: "sk-x" });
    expect(openai).toMatchObject({ endpoint: "https://api.openai.com/v1/chat/completions" });
    const openrouter = extractionConfig(base, {
      provider: "openrouter",
      model: "qwen/qwen2.5-vl-72b-instruct",
      endpoint: "http://angreifer.example/v1",
      apiKey: "sk-or-v1-x",
    });
    expect(openrouter).toMatchObject({ endpoint: "https://openrouter.ai/api/v1/chat/completions" });
  });
});
