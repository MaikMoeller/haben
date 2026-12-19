import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { StoredExtractionInput } from "./extraction-key.ts";

/**
 * Anthropic-Schlüssel aus den Einstellungen: verschlüsselt gespeichert, im Änderungsprotokoll ohne den Schlüssel, und die
 * Auslesung nutzt ihn, solange die Umgebung keinen Anbieter vorgibt (der Vorrang selbst: extraction-config.test.ts).
 */
describe.skipIf(!testDatabaseUrl)("Schlüssel der KI-Auslesung (Postgres)", () => {
  let key: typeof import("./extraction-key.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const SCHLUESSEL = "sk-ant-api03-test_geheim-1";

  beforeAll(async () => {
    sql = await setupTestDb();
    // Die Tests laufen ohne Anbieter in der Umgebung, wie eine frische Instanz
    for (const name of ["ANTHROPIC_API_KEY", "EXTRACTION_PROVIDER", "EXTRACTION_BASE_URL"]) delete process.env[name];
    key = await import("./extraction-key.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate extraction_key, audit_log cascade`;
  });

  it("speichert den Schlüssel nur verschlüsselt und protokolliert Eintragen, Ersetzen und Entfernen ohne ihn", async () => {
    await key.saveExtractionKey(actor, `  ${SCHLUESSEL}  `);
    const [row] = await sql`select ciphertext from extraction_key`;
    expect(Buffer.from(row!.ciphertext).toString("latin1")).not.toContain("test_geheim");
    expect(await key.loadExtractionKey()).toMatchObject({ provider: "anthropic", model: null, endpoint: null, apiKey: SCHLUESSEL });

    await key.saveExtractionKey(actor, "sk-ant-api03-test_geheim-2");
    expect(await key.loadExtractionKey()).toMatchObject({ apiKey: "sk-ant-api03-test_geheim-2" });
    await key.deleteExtractionKey(actor);
    expect(await key.loadExtractionKey()).toBeNull();

    const audit = await sql`select action, coalesce(new_value, old_value)::text as data from audit_log where table_name = 'extraction_key' order by id`;
    expect(audit.map((a) => a.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    for (const { data } of audit) {
      expect(data).not.toContain("test_geheim");
      expect(data).not.toContain("ciphertext");
    }
  });

  it("lehnt alles ab, was kein Anthropic-Schlüssel ist, und speichert dann nichts", async () => {
    for (const falsch of ["", "sk-proj-openai", "sk-ant-mit leerzeichen", `sk-ant-${"x".repeat(500)}`]) {
      await expect(key.saveExtractionKey(actor, falsch)).rejects.toThrow();
    }
    expect(await key.loadExtractionKey()).toBeNull();
  });

  it("speichert OpenAI, OpenRouter und Ollama mit Modell und Adresse; Ollama braucht keinen Schlüssel", async () => {
    await key.saveExtractionKey(actor, {
      provider: "openrouter",
      model: "qwen/qwen2.5-vl-72b-instruct",
      apiKey: "sk-or-v1-test_geheim",
    });
    expect(await key.loadExtractionKey()).toMatchObject({
      provider: "openrouter",
      model: "qwen/qwen2.5-vl-72b-instruct",
      endpoint: null,
      apiKey: "sk-or-v1-test_geheim",
    });

    // Ollama: ohne Schlüssel, mit eigener Adresse
    await key.saveExtractionKey(actor, { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://ollama.example.de/v1" });
    expect(await key.loadExtractionKey()).toEqual({
      provider: "ollama",
      model: "qwen2.5vl:7b",
      endpoint: "https://ollama.example.de/v1",
      apiKey: null,
    });
    const [row] = await sql`select ciphertext from extraction_key`;
    expect(row!.ciphertext).toBeNull();

    // OpenAI: Schlüssel und Modell sind Pflicht
    await expect(key.saveExtractionKey(actor, { provider: "openai", model: "gpt-5.2" })).rejects.toThrow();
    await key.saveExtractionKey(actor, { provider: "openai", model: "gpt-5.2", apiKey: "sk-proj-test_geheim" });
    expect(await key.loadExtractionKey()).toMatchObject({ provider: "openai", model: "gpt-5.2", apiKey: "sk-proj-test_geheim" });
  });

  it("lehnt falsche Schlüsselform, fehlendes Modell und ungültige Adresse der neuen Anbieter ab", async () => {
    const falsch: StoredExtractionInput[] = [
      { provider: "openai", model: "gpt-5.2", apiKey: "kein-schluessel" },
      { provider: "openai", model: "mit leer", apiKey: "sk-proj-x" },
      { provider: "openrouter", model: "qwen/qwen2.5-vl-72b-instruct", apiKey: "sk-proj-falsch" },
      { provider: "ollama", model: "", apiKey: null },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "ftp://ollama.example.de/v1" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://nutzer:passwort@ki.example.de/v1" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://ki.example.de/v1?api_key=geheim" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "http://localhost:11434/v1" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "http://127.0.0.1:11434/v1" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "http://169.254.169.254/latest" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://metadata.google.internal/v1" },
      { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "http://[::1]:11434/v1" },
      { provider: "openai-compatible", model: "qwen2.5vl:7b", endpoint: "", apiKey: null },
      { provider: "openai-compatible", model: "qwen2.5vl:7b", endpoint: "keine-adresse" },
    ];
    for (const input of falsch) await expect(key.saveExtractionKey(actor, input)).rejects.toThrow();
    expect(await key.loadExtractionKey()).toBeNull();
  });

  it("behält einen gespeicherten optionalen Schlüssel, wenn das Feld leer bleibt; ein anderer Anbieter übernimmt ihn nicht", async () => {
    await key.saveExtractionKey(actor, { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://ollama.example.de/v1", apiKey: "geheim-proxy" });
    await key.saveExtractionKey(actor, { provider: "ollama", model: "qwen2.5vl:7b", endpoint: "https://ollama2.example.de/v1", apiKey: null });
    expect(await key.loadExtractionKey()).toMatchObject({ endpoint: "https://ollama2.example.de/v1", apiKey: "geheim-proxy" });

    await key.saveExtractionKey(actor, { provider: "openai-compatible", model: "qwen2.5vl:7b", endpoint: "https://ki.example.de/v1", apiKey: null });
    expect(await key.loadExtractionKey()).toMatchObject({ provider: "openai-compatible", apiKey: null });
  });

  it("behält den Schlüssel eines Cloud-Anbieters, wenn nur das Modell geändert wird", async () => {
    await key.saveExtractionKey(actor, { provider: "openai", model: "gpt-5.2", apiKey: "sk-proj-test_geheim" });
    await key.saveExtractionKey(actor, { provider: "openai", model: "gpt-5.2-mini" });
    expect(await key.loadExtractionKey()).toMatchObject({ provider: "openai", model: "gpt-5.2-mini", apiKey: "sk-proj-test_geheim" });
  });

  it("schaltet die Auslesung mit Claude ein und wieder aus; die Einstellungen nennen die Herkunft, nie den Schlüssel", async () => {
    expect(await extraction.extractionAvailable()).toBe(false);
    expect(await extraction.extractionSettings()).toMatchObject({ provider: null, source: null, keyEditable: true });

    await key.saveExtractionKey(actor, SCHLUESSEL);
    expect(await extraction.extractionAvailable()).toBe(true);
    const settings = await extraction.extractionSettings();
    expect(settings).toMatchObject({ provider: "anthropic", source: "einstellungen", keyEditable: true, keySet: true });
    expect(JSON.stringify(settings)).not.toContain("test_geheim");

    await key.deleteExtractionKey(actor);
    expect(await extraction.extractionAvailable()).toBe(false);
  });
});
