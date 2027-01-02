import type { FormEvent, RefObject } from "react";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { AnlageDatumFeld } from "./AnlageDatumFeld.tsx";
import { CsvExistingArticleMode, type ExistingArticleMode } from "./CsvExistingArticleMode.tsx";
import type { Preview } from "./CsvPreviewCard.tsx";
import { Field } from "./Field.tsx";
import { FilePicker } from "./FilePicker.tsx";

export type CsvSettings = {
  encoding: "auto" | "utf-8" | "windows-1252";
  delimiter: "auto" | ";" | "," | "\t";
  stichtag: string;
  existingArticles: ExistingArticleMode;
};

/** Datei und Einstellungen des CSV-Imports (docs/csv-import.md); „Vorschau“ liest sie damit */
export function CsvFileCard({
  kind,
  fastbill,
  busy,
  inputRef,
  settings,
  onChange,
  onSubmit,
  onFastbill,
}: {
  kind: Preview["kind"];
  fastbill: boolean;
  busy: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  settings: CsvSettings;
  onChange: (patch: Partial<CsvSettings>) => void;
  onSubmit: (event: FormEvent) => void;
  onFastbill: () => void;
}) {
  return (
    <form noValidate className="card stack" onSubmit={nachPruefung(onSubmit)} aria-labelledby="csv-file-heading">
      <h2 id="csv-file-heading">Datei</h2>
      <div className="form-grid">
        <Field label="CSV-Datei" hint="Bis 5 MB und 5.000 Zeilen, erste Zeile mit den Spaltennamen." style={{ gridColumn: "1 / -1" }}>
          {(control) => <FilePicker {...control} inputRef={inputRef} name="file" accept=".csv,.txt,text/csv" required />}
        </Field>
        <Field label="Trennzeichen">
          {(control) => (
            <select {...control} value={settings.delimiter} onChange={(e) => onChange({ delimiter: e.target.value as CsvSettings["delimiter"] })}>
              <option value="auto">Automatisch erkennen</option>
              <option value=";">Semikolon</option>
              <option value=",">Komma</option>
              <option value={"\t"}>Tabulator</option>
            </select>
          )}
        </Field>
        <Field label="Kodierung">
          {(control) => (
            <select {...control} value={settings.encoding} onChange={(e) => onChange({ encoding: e.target.value as CsvSettings["encoding"] })}>
              <option value="auto">Automatisch erkennen</option>
              <option value="utf-8">UTF-8</option>
              <option value="windows-1252">Windows-1252 (Excel unter Windows)</option>
            </select>
          )}
        </Field>
        {kind === "anlagen" && (
          <Field label="Erster Tag in Haben" hint="Ein Monatserster, in der Regel der 01.01. des ersten Jahres in Haben; Restbuchwert zum Vortag.">
            {(control) => <AnlageDatumFeld {...control} value={settings.stichtag} required onChange={(wert) => onChange({ stichtag: wert })} />}
          </Field>
        )}
        {kind === "artikel" && <CsvExistingArticleMode value={settings.existingArticles} onChange={(existingArticles) => onChange({ existingArticles })} />}
      </div>
      {fastbill && (
        <p className="muted small" style={{ margin: 0 }}>
          Statt einer Datei: „Aus FastBill holen“ ruft den Artikelkatalog mit dem API-Schlüssel aus dem Umzug ab, je 100 Artikel eine Anfrage.
        </p>
      )}
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Vorschau
        </button>
        {fastbill && (
          <button type="button" className="btn" disabled={busy} onClick={onFastbill}>
            Aus FastBill holen
          </button>
        )}
      </div>
    </form>
  );
}
