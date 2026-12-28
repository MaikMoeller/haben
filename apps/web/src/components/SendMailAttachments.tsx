import { type Belegart, belegartWorte } from "@haben/core";
import { formatSize } from "../lib/format.ts";
import { UploadButton } from "./UploadButton.tsx";

/** Lädt vor dem Versand lokal gewählte PDFs hoch und liefert übernommene IDs/Zeilen sowie noch offene Fehlerdateien */
export async function uploadPendingAttachments(
  upload: (args: { data: FormData }) => Promise<{ results: { filename: string; id?: string; error?: string }[] }>,
  invoiceId: string,
  files: File[],
) {
  const formData = new FormData();
  formData.append("kind", "rechnung");
  formData.append("ownerId", invoiceId);
  for (const file of files) formData.append("files", file);
  const { results } = await upload({ data: formData });
  const uploadedIds: string[] = [];
  const addedRows: { id: string; filename: string }[] = [];
  const failedFiles: File[] = [];
  const errors: string[] = [];
  results.forEach((r, index) => {
    const file = files[index];
    if (r.error || !r.id) {
      if (file) failedFiles.push(file);
      errors.push(r.error ?? `${r.filename}: Hochladen fehlgeschlagen.`);
    } else {
      uploadedIds.push(r.id);
      addedRows.push({ id: r.id, filename: r.filename });
    }
  });
  return { uploadedIds, addedRows, failedFiles, errors };
}

/** Zusätzliche Anhänge des Belegs zur Auswahl (#272, #415); bei Rechnungen lassen sich hier auch neue PDFs nachreichen */
export function ZusatzAnhaenge({
  art,
  titel = "Zusätzliche Anhänge mitsenden",
  anhaenge,
  gewaehlt,
  onGewaehlt,
  canAdd,
  pendingFiles,
  onAddFiles,
  onRemovePending,
  busy,
  planned = false,
}: {
  art?: Belegart;
  titel?: string;
  anhaenge: { id: string; filename: string }[];
  gewaehlt: string[];
  onGewaehlt: (ids: string[]) => void;
  canAdd: boolean;
  pendingFiles: File[];
  onAddFiles: (files: File[]) => void;
  onRemovePending: (index: number) => void;
  busy: boolean;
  /** Ein Termin ist gewählt (#4062) */
  planned?: boolean;
}) {
  if (anhaenge.length === 0 && !canAdd) return null;
  return (
    <fieldset className="stack" style={{ gap: 8, border: 0, margin: 0, padding: 0 }}>
      <legend className="small" style={{ padding: 0, marginBottom: 4 }}>
        {titel}
      </legend>
      {anhaenge.map((a) => (
        <label key={a.id} className="checkbox" style={{ overflowWrap: "anywhere" }}>
          <input
            type="checkbox"
            checked={gewaehlt.includes(a.id)}
            onChange={(e) => onGewaehlt(e.target.checked ? [...gewaehlt, a.id] : gewaehlt.filter((x) => x !== a.id))}
          />
          {a.filename}
        </label>
      ))}
      {pendingFiles.length > 0 && (
        <ul className="stack" style={{ gap: 8, listStyle: "none", margin: 0, padding: 0 }} aria-label="Neu ausgewählte Anhänge">
          {pendingFiles.map((file, index) => (
            <li key={`${file.name}-${file.size}-${file.lastModified}`} className="history-row">
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                {file.name} <span className="small muted">({formatSize(file.size)}, noch nicht gespeichert)</span>
              </span>
              <button
                type="button"
                className="link-button"
                disabled={busy}
                onClick={() => onRemovePending(index)}
                aria-label={`${file.name} vor dem Senden entfernen`}
              >
                Entfernen
              </button>
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <>
          <div className="actions">
            <UploadButton
              multiple
              accept="application/pdf,.pdf"
              disabled={busy}
              inputLabel="Weitere PDF-Anhänge für den Versand auswählen"
              onFiles={onAddFiles}
            >
              PDF anhängen
            </UploadButton>
          </div>
          <p className="small muted" style={{ margin: 0 }}>
            {planned
              ? `Neu ausgewählte PDFs werden beim Planen dauerhaft an der ${belegartWorte(art).wort} gespeichert, auch wenn du den Versand zurücknimmst.`
              : `Neu ausgewählte PDFs werden beim Senden dauerhaft an der ${belegartWorte(art).wort} gespeichert.`}
          </p>
        </>
      )}
    </fieldset>
  );
}
