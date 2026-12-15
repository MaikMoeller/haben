import type { getExtractionSettings } from "../server/functions/documents.ts";
import type { ReactNode } from "react";
import { NewTabLink } from "./NewTabLink.tsx";

type Settings = Awaited<ReturnType<typeof getExtractionSettings>>;

export const EXTRACTION_DOCS = "https://haben.app/einrichtung.html#ki-auslesung-von-belegen";

const PROVIDER = {
  anthropic: "Anthropic (Claude, Cloud)",
  "openai-compatible": "Eigener Dienst (OpenAI-kompatibel)",
} as const;

/**
 * Was bei PDFs an den eigenen Dienst geht, nach EXTRACTION_INPUT (#329, extraction-openai.ts › modelInput): Text der
 * Textschicht und/oder Seitenbilder, beides höchstens für die ersten `maxPages` Seiten
 */
export function pdfEingabe(input: NonNullable<Settings["input"]>, maxPages: number | null): string {
  const eine = maxPages === 1;
  if (input === "text")
    return `Text ${eine ? "der ersten Seite" : `der ersten ${maxPages} Seiten`} aus der Textschicht, keine Bilder; Scans und Fotos liest der Dienst nicht`;
  if (input === "bild") return eine ? "Die erste Seite als Bild" : `Die ersten ${maxPages} Seiten als Bilder`;
  return eine
    ? "Text der ersten Seite aus der Textschicht und die Seite als Bild"
    : `Text der ersten ${maxPages} Seiten aus der Textschicht und die Seiten als Bilder`;
}

/**
 * Einstellungen → KI-Assistenten und API: wer Belege ausliest. Gibt die Umgebung keinen Anbieter vor, steht unter der
 * Anzeige das Formular für den Anthropic-Schlüssel (`children`, ExtractionKeyForm); die Seite reicht es herein, damit die
 * Karte ohne Serverfunktionen ladbar bleibt (ExtractionCard.test.ts).
 */
export function ExtractionCard({ settings, children }: { settings: Settings; children?: ReactNode }) {
  const docs = <NewTabLink href={EXTRACTION_DOCS}>Belegauslesung einrichten</NewTabLink>;
  return (
    <section className="card" aria-labelledby="extraction-heading">
      <h2 id="extraction-heading">Belegauslesung</h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        E-Rechnungen liest Haben immer selbst. Andere PDFs und Fotos füllt auf Wunsch ein Modell vor: Claude über die Anthropic-API oder ein Vision-Modell über
        eine OpenAI-kompatible Schnittstelle, selbst betrieben mit Ollama, LM Studio oder vLLM oder als Dienst wie OpenRouter. Die Felder bleiben „Zu prüfen“,
        bis du sie bestätigst.{" "}
        {settings.keyEditable
          ? "Claude richtest du hier mit einem eigenen Schlüssel der Anthropic-API ein, einen anderen Dienst über Umgebungsvariablen auf dem Server."
          : "Eingestellt ist die Auslesung über Umgebungsvariablen auf dem Server."}
      </p>
      {settings.provider === null ? (
        <div className="banner banner-info">Die KI-Auslesung ist aus. Belege, die keine E-Rechnung sind, füllst du von Hand aus. {docs}</div>
      ) : (
        <>
          <dl className="small" style={{ margin: 0, display: "grid", gridTemplateColumns: "max-content 1fr", gap: "4px 16px" }}>
            <dt className="muted">Anbieter</dt>
            <dd style={{ margin: 0 }}>{PROVIDER[settings.provider]}</dd>
            {settings.provider === "anthropic" && (
              <>
                <dt className="muted">Schlüssel</dt>
                <dd style={{ margin: 0 }}>{settings.source === "einstellungen" ? "hier hinterlegt" : "aus der Umgebung des Servers"}</dd>
              </>
            )}
            <dt className="muted">Modell</dt>
            <dd className="mono" style={{ margin: 0, overflowWrap: "anywhere" }}>
              {settings.model}
            </dd>
            {settings.endpoint && (
              <>
                <dt className="muted">Adresse</dt>
                <dd className="mono" style={{ margin: 0, overflowWrap: "anywhere" }}>
                  {settings.endpoint}
                </dd>
                <dt className="muted">Schlüssel</dt>
                <dd style={{ margin: 0 }}>{settings.keySet ? "gesetzt" : "keiner"}</dd>
                <dt className="muted">PDF</dt>
                <dd style={{ margin: 0 }}>{pdfEingabe(settings.input ?? "text-und-bild", settings.maxPages)}</dd>
                <dt className="muted">Wartezeit</dt>
                <dd style={{ margin: 0 }}>{settings.timeoutSeconds} Sekunden</dd>
              </>
            )}
          </dl>
          <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
            {settings.provider === "openai-compatible"
              ? "Belege gehen nur an diesen Dienst. Ist er nicht erreichbar oder antwortet er falsch, steht der Fehler am Beleg; Haben weicht nicht auf einen anderen Anbieter aus."
              : "Belege gehen an die Anthropic-API."}{" "}
            {docs}
          </p>
        </>
      )}
      {settings.keyEditable && children}
    </section>
  );
}
