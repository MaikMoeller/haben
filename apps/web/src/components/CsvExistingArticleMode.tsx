import { Field } from "./Field.tsx";

export type ExistingArticleMode = "ueberspringen" | "aktualisieren";

/** Auswahl gilt nur für den Artikelimport und baut dessen Vorschau neu auf. */
export function CsvExistingArticleMode({ value, onChange }: { value: ExistingArticleMode; onChange: (value: ExistingArticleMode) => void }) {
  return (
    <Field label="Vorhandene Artikel">
      {(control) => (
        <select {...control} value={value} onChange={(event) => onChange(event.target.value as ExistingArticleMode)}>
          <option value="ueberspringen">Vorhandene überspringen</option>
          <option value="aktualisieren">Vorhandene aktualisieren</option>
        </select>
      )}
    </Field>
  );
}
