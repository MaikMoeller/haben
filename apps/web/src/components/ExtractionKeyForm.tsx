import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import {
  EXTRACTION_PROVIDER_ORDER,
  EXTRACTION_PROVIDERS,
  extractionBaseEndpoint,
  extractionEndpointError,
  extractionKeyError,
  extractionModelError,
  type ExtractionProvider,
} from "../lib/extraction-providers.ts";
import { useAction } from "../lib/use-action.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import type { getExtractionSettings } from "../server/functions/documents.ts";
import { deleteExtractionKeyFn, saveExtractionKeyFn } from "../server/functions/documents.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

type Settings = Awaited<ReturnType<typeof getExtractionSettings>>;
type FormError = (key: "key" | "model" | "endpoint") => string | undefined;

interface FieldState {
  provider: ExtractionProvider;
  model: string;
  endpoint: string;
  key: string;
  keepHint: boolean;
}

/**
 * Einstellungen › KI-Assistenten und API: Zugang der Belegauslesung eintragen, ersetzen oder entfernen — Anthropic,
 * OpenAI, OpenRouter, Ollama oder ein eigener OpenAI-kompatibler Dienst. Nur zu sehen, solange die Umgebung keinen
 * Anbieter vorgibt. Der Schlüssel kommt nie zurück in den Browser; beim Ersetzen trägst du ihn neu ein.
 */
export function ExtractionKeyForm({ settings }: { settings: Settings }) {
  const router = useRouter();
  const save = useServerFn(saveExtractionKeyFn);
  const remove = useServerFn(deleteExtractionKeyFn);
  const { busy, notice, run } = useAction();
  const [provider, setProvider] = useState<ExtractionProvider>((settings.providerKind as ExtractionProvider | undefined) ?? "anthropic");
  const [model, setModel] = useState(settings.model ?? "");
  const [endpoint, setEndpoint] = useState(extractionBaseEndpoint(settings.endpoint));
  const [key, setKey] = useState("");
  const [removing, setRemoving] = useState(false);
  const stored = settings.source === "einstellungen";
  const current = EXTRACTION_PROVIDERS[provider];
  // Gespeicherten Schlüssel desselben Anbieters behalten, wenn das Feld leer bleibt
  const keepExisting = stored && settings.keySet && (settings.providerKind === provider || (provider === "anthropic" && settings.provider === "anthropic"));
  const { form, error, check } = useSubmitCheck({
    key: extractionKeyError(provider, key, keepExisting),
    model: extractionModelError(provider, model),
    endpoint: extractionEndpointError(provider, endpoint),
  });

  const changeProvider = (next: ExtractionProvider) => {
    setProvider(next);
    // Adresse und Modell gehören zum Anbieter: beim Wechsel gilt dessen Vorgabe, keine Reste des vorherigen
    setEndpoint(EXTRACTION_PROVIDERS[next].endpoint);
    setKey("");
    if (next !== "anthropic") setModel("");
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await save({
        data: {
          provider,
          model: provider === "anthropic" ? null : model.trim() || null,
          endpoint: provider === "anthropic" || current.endpointFixed ? null : endpoint.trim() || null,
          apiKey: key.trim() || null,
        },
      });
      setKey("");
      await router.invalidate();
    }, `Zugang gespeichert. Neue Belege liest ${current.label} jetzt aus.`);
  };

  return (
    <>
      <ExtractionRemoveDialog
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() =>
          void run(async () => {
            await remove();
            setProvider("anthropic");
            setModel("");
            setEndpoint("");
            setKey("");
            await router.invalidate();
          }, "Zugang entfernt. Die KI-Auslesung ist aus.")
        }
      />
      <form ref={form} onSubmit={onSubmit} className="stack" style={{ gap: 12, maxWidth: 520 }} noValidate>
        <ExtractionFields
          state={{ provider, model, endpoint, key, keepHint: keepExisting }}
          error={error}
          onProvider={changeProvider}
          onModel={setModel}
          onEndpoint={setEndpoint}
          onKey={setKey}
        />
        <div className="actions" style={{ flexWrap: "wrap" }}>
          {stored && (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setRemoving(true)}>
              Entfernen
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {stored ? "Zugang ersetzen" : "Zugang speichern"}
          </button>
        </div>
      </form>
      <NoticeBanner notice={notice} />
    </>
  );
}

/** Anbieterwahl und die Felder, die zu ihm gehören */
function ExtractionFields({
  state,
  error,
  onProvider,
  onModel,
  onEndpoint,
  onKey,
}: {
  state: FieldState;
  error: FormError;
  onProvider: (value: ExtractionProvider) => void;
  onModel: (value: string) => void;
  onEndpoint: (value: string) => void;
  onKey: (value: string) => void;
}) {
  const { provider, model, endpoint, key, keepHint } = state;
  const current = EXTRACTION_PROVIDERS[provider];
  return (
    <>
      <Field
        label="Anbieter"
        hint="Genau einer gilt. Ist auf dem Server ein Anbieter über Umgebungsvariablen gesetzt, hat der Vorrang und dieses Formular fehlt."
      >
        {(control) => (
          <select {...control} value={provider} onChange={(event) => onProvider(event.target.value as ExtractionProvider)}>
            {EXTRACTION_PROVIDER_ORDER.map((value) => (
              <option key={value} value={value}>
                {EXTRACTION_PROVIDERS[value].label}
              </option>
            ))}
          </select>
        )}
      </Field>
      {provider !== "anthropic" && (
        <Field label="Modell" hint={current.modelHint} error={error("model")}>
          {(control) => (
            <input
              {...control}
              type="text"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              value={model}
              placeholder={current.modelPlaceholder}
              onChange={(e) => onModel(e.target.value)}
            />
          )}
        </Field>
      )}
      {!current.endpointFixed && (
        <Field
          label={provider === "ollama" ? "Adresse (Ollama)" : "Adresse"}
          hint={
            provider === "ollama"
              ? "Öffentlich erreichbare Basisadresse der OpenAI-kompatiblen Schnittstelle. Lokales Ollama auf dem Server richtest du über EXTRACTION_BASE_URL ein."
              : "Basisadresse des Dienstes, etwa https://ki.example.de/v1. /chat/completions hängt Haben selbst an."
          }
          error={error("endpoint")}
        >
          {(control) => (
            <input
              {...control}
              type="url"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              value={endpoint}
              placeholder="https://ollama.example.de/v1"
              onChange={(e) => onEndpoint(e.target.value)}
            />
          )}
        </Field>
      )}
      <Field label={current.keyLabel} hint={current.keyHint} error={error("key")}>
        {(control) => (
          <input
            {...control}
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            value={key}
            placeholder={keepHint ? "Gespeichert – leer lassen, um ihn zu behalten" : current.keyPlaceholder}
            onChange={(e) => onKey(e.target.value)}
          />
        )}
      </Field>
    </>
  );
}

function ExtractionRemoveDialog({ open, onClose, onConfirm }: { open: boolean; onClose: () => void; onConfirm: () => void }) {
  return (
    <ConfirmDialog open={open} title="Zugang entfernen?" confirmLabel="Entfernen" danger onConfirm={onConfirm} onClose={onClose}>
      <p>Haben vergisst Anbieter, Modell, Adresse und Schlüssel und liest neue Belege nicht mehr aus. Bereits ausgelesene Felder bleiben, wie sie sind.</p>
    </ConfirmDialog>
  );
}
