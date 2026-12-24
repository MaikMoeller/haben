import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { useLoadedState } from "../lib/use-loaded-state.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { UploadButton } from "./UploadButton.tsx";

/** Datei als Base64 ohne data:-Präfix */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(new Error("Die Datei ließ sich nicht lesen."));
    reader.readAsDataURL(file);
  });
}

export interface ImageUploadTexts {
  /** Nomen für die Rückfrage „… entfernen?“, z. B. „Logo“ */
  name: string;
  empty: string;
  alt: string;
  fileLabel: string;
  upload: string;
  replace: string;
  saved: string;
  removed: string;
  /** Folgen des Entfernens in der Rückfrage */
  removeConsequence: string;
  tooBig: string;
}

export interface ImageUploadCheck {
  fallbackReasons: string[];
  fallbackImage?: string;
}

/** Bild hochladen oder entfernen; wird sofort gespeichert. Der Loader bleibt außen, damit das Feld auch im Belegeditor passt */
export function ImageUpload({
  sha256,
  url,
  maxBytes,
  accept = "image/png,image/jpeg",
  texts,
  upload,
  remove,
  load,
  onChanged,
  disabled,
  describedBy,
  prepareUpload,
}: {
  sha256: string | null;
  url: string;
  maxBytes: number;
  accept?: string;
  texts: ImageUploadTexts;
  upload: (input: { data: { base64: string; fallbackConfirmed?: boolean } }) => Promise<unknown>;
  prepareUpload?: (input: { data: { base64: string } }) => Promise<ImageUploadCheck>;
  remove: () => Promise<unknown>;
  load: () => Promise<{ sha256: string } | null>;
  onChanged?: (sha256: string | null) => unknown;
  /** Nur das Hochladen; Entfernen geht immer */
  disabled?: boolean | undefined;
  describedBy?: string | undefined;
}) {
  const [current, setCurrent] = useLoadedState(sha256);
  const { busy, notice, run, setNotice } = useAction();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pendingFallback, setPendingFallback] = useState<{ base64: string; reasons: string[] } | null>(null);

  // Erst melden, dann zeigen: So ist der Loader frisch, sobald das Bild dasteht
  const change = (work: () => Promise<unknown>, text: string) =>
    run(async () => {
      await work();
      const info = await load();
      await onChanged?.(info?.sha256 ?? null);
      setCurrent(info?.sha256 ?? null);
    }, text);

  async function onFile(file: File) {
    if (file.size > maxBytes) {
      await run(() => Promise.reject(new Error(texts.tooBig)), texts.saved);
      return;
    }
    await run(async () => {
      const base64 = await readBase64(file);
      const check = prepareUpload ? await prepareUpload({ data: { base64 } }) : undefined;
      if (check && check.fallbackReasons.length > 0) {
        setPendingFallback({ base64: check.fallbackImage ?? base64, reasons: check.fallbackReasons });
        return;
      }
      await upload({ data: { base64 } });
      const info = await load();
      await onChanged?.(info?.sha256 ?? null);
      setCurrent(info?.sha256 ?? null);
      setNotice({ tone: "ok", text: texts.saved });
    });
  }

  return (
    <div className="logo-upload">
      {current ? <img src={`${url}${url.includes("?") ? "&" : "?"}v=${current.slice(0, 12)}`} alt={texts.alt} /> : <p className="small">{texts.empty}</p>}
      <div className="actions">
        <UploadButton
          accept={accept}
          disabled={busy || disabled}
          aria-describedby={describedBy}
          inputLabel={texts.fileLabel}
          onFiles={([file]) => file && onFile(file)}
        >
          {current ? texts.replace : texts.upload}
        </UploadButton>
        {current && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setConfirmRemove(true)}>
            Entfernen
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirmRemove}
        title={`${texts.name} entfernen?`}
        confirmLabel="Entfernen"
        danger
        onConfirm={() => void change(remove, texts.removed)}
        onClose={() => setConfirmRemove(false)}
      >
        <p>{texts.removeConsequence}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={pendingFallback !== null}
        title="PDF nur als Bild verwenden?"
        confirmLabel="Als Bild speichern"
        onConfirm={() => {
          if (!pendingFallback) return;
          const base64 = pendingFallback.base64;
          setPendingFallback(null);
          void change(() => upload({ data: { base64 } }), texts.saved);
        }}
        onClose={() => setPendingFallback(null)}
      >
        <p>Dieses PDF lässt sich nicht verlustfrei als Briefpapier einbinden. Folgende Punkte sind aufgefallen:</p>
        <ul>
          {pendingFallback?.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
        <p>
          Haben kann dieses PDF deshalb nur als Bild einbinden. Dabei gehen auswählbarer Text und Links verloren. Erst nach deiner Bestätigung wird es
          gespeichert.
        </p>
      </ConfirmDialog>
      <NoticeBanner notice={notice} />
    </div>
  );
}
