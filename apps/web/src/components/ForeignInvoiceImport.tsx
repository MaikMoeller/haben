import { useState } from "react";
import { readForeignInvoice } from "../server/functions/fremdrechnung.ts";
import { ActionBar } from "./ActionBar.tsx";
import { type DocumentPreview, PreviewLayout } from "./DocumentPreview.tsx";
import { Field } from "./Field.tsx";
import { ActionBarPreviewButton, PreviewButton } from "./PreviewButton.tsx";
import { FilePicker } from "./FilePicker.tsx";
import { ForeignCancellationForm } from "./ForeignCancellationForm.tsx";
import { ForeignCorrectionForm } from "./ForeignCorrectionForm.tsx";
import { ForeignCorrectionBeforeStartForm } from "./ForeignCorrectionBeforeStartForm.tsx";
import { ForeignInvoiceForm } from "./ForeignInvoiceForm.tsx";
import { useErsterPlatz } from "../lib/use-erster-platz.ts";
import { FehlerBanner } from "./ForeignInvoiceParts.tsx";
import { UebernahmeAnsicht, useUebernahmeVorschau } from "./UebernahmeVorschau.tsx";

export type Read = Awaited<ReturnType<typeof readForeignInvoice>>;

/**
 * Rechnung aus einem Fremdsystem übernehmen (#660): Original-PDF wählen, die Angaben prüfen (bei einer E-Rechnung kommen sie
 * aus der Datei) und übernehmen. Nummer und PDF bleiben, gebucht wird wie beim Festschreiben einer eigenen Rechnung.
 */
export function ForeignInvoiceImport({
  onClose,
  onAdopted,
  vorgabe,
  platz,
}: {
  onClose: () => void;
  /** Statt zur Rechnung zu springen: etwa zur nächsten wartenden Rechnung unter „Zu übernehmen“ */
  onAdopted?: () => void;
  /** Eine wartende Datei aus Postfach oder REST-API; `quelle` sagt, wie sie kam, etwa „Per E-Mail von Webshop“ */
  vorgabe?: { file: File; data: Read; postfach: string; quelle: string };
  /** Ob diese Karte ihr PDF neben das Formular heftet; ohne Angabe entscheidet sie selbst (lib/use-erster-platz.ts) */
  platz?: boolean;
}) {
  const [read, setRead] = useState<{ file: File; data: Read } | null>(vorgabe ?? null);
  const [error, setError] = useState<string | null>(null);
  // Nach dem Ablegen im Archiv gibt es nichts mehr zu wählen
  const [abgelegt, setAbgelegt] = useState(false);
  // Einmal mit Datei, behält die Karte ihren Platz, auch während die nächste Datei gelesen wird
  const [belegt, setBelegt] = useState(false);

  async function choose(file: File | null) {
    setRead(null);
    setError(null);
    if (!file) return setBelegt(false);
    const form = new FormData();
    form.set("file", file);
    try {
      setRead({ file, data: await readForeignInvoice({ data: form }) });
      setBelegt(true);
    } catch (e) {
      setBelegt(false);
      setError(e instanceof Error ? e.message : "Die Datei lässt sich nicht lesen.");
    }
  }

  // Die Karte „Zu übernehmen“ hält ihren Platz selbst: Dieses Formular beginnt dort je Eintrag neu
  const eigener = useErsterPlatz(vorgabe === undefined && belegt);
  const preview = useUebernahmeVorschau(platz ?? eigener);

  return (
    <PreviewLayout
      preview={preview}
      file
      label="Beleg"
      caption={read?.file.name}
      sheet={read ? <UebernahmeAnsicht key={read.file.name + read.file.size + read.file.lastModified} file={read.file} /> : null}
    >
      <section className="card form-card" aria-labelledby="fremdrechnung-heading">
        <KartenKopf preview={read && !preview.pinned ? preview : null} />
        {!abgelegt && (
          <div className="form-section">
            <FehlerBanner text={error} />
            {vorgabe ? (
              <p className="muted" style={{ margin: 0 }}>
                {vorgabe.quelle}: <span className="mono small">{vorgabe.file.name}</span>
              </p>
            ) : (
              <Field label="Original der Rechnung, des Stornos oder der Korrektur (PDF, auch ZUGFeRD)">
                {(control) => <FilePicker {...control} accept="application/pdf,.pdf" onChange={(e) => void choose(e.target.files?.[0] ?? null)} />}
              </Field>
            )}
          </div>
        )}
        <Formular read={read} postfach={vorgabe?.postfach} onAdopted={onAdopted} onArchiviert={() => setAbgelegt(true)} onClose={onClose} />
        {read && !preview.pinned && (
          <ActionBar>
            <ActionBarPreviewButton preview={preview} text="Beleg" />
          </ActionBar>
        )}
      </section>
    </PreviewLayout>
  );
}

function KartenKopf({ preview }: { preview: DocumentPreview | null }) {
  return (
    <div className="form-card-head">
      <div className="uebernahme-kopf">
        <h2 id="fremdrechnung-heading">Ausgangsrechnung hochladen</h2>
        {preview && (
          <div className="actions">
            <PreviewButton preview={preview} />
          </div>
        )}
      </div>
      <p className="muted">
        Für Rechnungen, die ein anderes Programm geschrieben und verschickt hat, und deren Stornos und Korrekturen. Auch eine Gutschrift, die dein Kunde für
        dich ausgestellt hat (Gutschriftverfahren), übernimmst du hier. Nummer und PDF bleiben unverändert, die Rechnung wird wie eine eigene gebucht und läuft
        danach durch Bankabgleich und Mahnwesen.
      </p>
    </div>
  );
}

/** Welches Formular zur gelesenen Datei gehört; ohne Datei nur „Abbrechen“ */
function Formular({
  read,
  postfach,
  onAdopted,
  onArchiviert,
  onClose,
}: {
  read: { file: File; data: Read } | null;
  postfach: string | undefined;
  onAdopted: (() => void) | undefined;
  onArchiviert: () => void;
  onClose: () => void;
}) {
  if (!read) {
    return (
      <div className="actions form-footer">
        <button type="button" className="btn" onClick={onClose}>
          Abbrechen
        </button>
      </div>
    );
  }
  const { file, data } = read;
  const { proposal } = data;
  const gemeinsam = { file, postfach, onAdopted, onClose };
  // Mit neuer Datei beginnt das Formular neu
  const key = file.name + file.size + file.lastModified;
  if (proposal.cancels) return <ForeignCancellationForm key={key} {...gemeinsam} proposal={proposal} cancels={proposal.cancels} />;
  if (proposal.korrigiert) return <ForeignCorrectionForm key={key} {...gemeinsam} proposal={proposal} korrigiert={proposal.korrigiert} />;
  if (proposal.vorStart) {
    return <ForeignCorrectionBeforeStartForm key={key} {...gemeinsam} read={data} vorStart={proposal.vorStart} onArchiviert={onArchiviert} />;
  }
  return <ForeignInvoiceForm key={key} {...gemeinsam} read={data} />;
}
