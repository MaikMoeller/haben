import { useId, useRef } from "react";
import { PFLICHTFELD_NAME_MAX, PFLICHTFELDER_MAX, pflichtfeldNameFehler } from "../lib/pflichtfelder.ts";
import type { FieldErrors } from "../lib/use-submit-check.ts";
import { Field } from "./Field.tsx";
import { Icon } from "./Icon.tsx";
import { EinklappAbschnitt, type Aufklappen } from "./firma/EinklappAbschnitt.tsx";

export interface RequiredFieldRow {
  key: string;
  name: string;
}

export const requiredFieldRows = (namen: readonly string[] = []): RequiredFieldRow[] => namen.map((name, i) => ({ key: `alt-${i}`, name }));

export function parseRequiredFields(rows: readonly RequiredFieldRow[]) {
  const errors: FieldErrors<string> = {};
  for (const [i, { key, name }] of rows.entries()) {
    const davor = rows.slice(0, i).map((row) => row.name);
    errors[`pflicht-${key}`] = pflichtfeldNameFehler(name, davor);
  }
  return { requiredFields: rows.map(({ name }) => name.trim()), errors };
}

/** Pflichtfelder am Artikel (#1142): Namen wie „Seriennummer“, die jede Rechnungsposition mit dem Artikel abfragt */
export function ArticleRequiredFields({
  rows,
  onChange,
  error,
  ...section
}: Aufklappen & {
  rows: RequiredFieldRow[];
  onChange: (rows: RequiredFieldRow[]) => void;
  error: (key: string) => string | undefined;
}) {
  const nextKey = useRef(0);
  const id = useId();
  const add = useRef<HTMLButtonElement>(null);
  function append() {
    const key = `neu-${nextKey.current++}`;
    onChange([...rows, { key, name: "" }]);
    requestAnimationFrame(() => document.getElementById(`${id}-${key}`)?.focus());
  }
  return (
    <EinklappAbschnitt id={id} titel="Pflichtfelder" kurz={rows.length === 1 ? "1 Pflichtfeld" : `${rows.length} Pflichtfelder`} {...section}>
      <div className="stack" style={{ gap: 12 }}>
        <p className="small muted" style={{ margin: 0 }}>
          Jede Rechnungsposition mit dem Artikel fragt nach diesen Angaben, etwa der Seriennummer. Ohne sie lässt sich die Rechnung nicht festschreiben. Der
          Artikel braucht dafür eine Artikelnummer.
        </p>
        {rows.map((row, i) => (
          <div className="form-row" key={row.key} style={{ display: "flex", gap: 8 }}>
            <Field id={`${id}-${row.key}`} label={`Pflichtfeld ${i + 1}`} error={error(`pflicht-${row.key}`)} style={{ flex: "1 1 220px", minWidth: 0 }}>
              {(control) => (
                <input
                  {...control}
                  value={row.name}
                  maxLength={PFLICHTFELD_NAME_MAX}
                  autoComplete="off"
                  onChange={(e) => onChange(rows.map((r) => (r.key === row.key ? { ...r, name: e.target.value } : r)))}
                />
              )}
            </Field>
            <button
              type="button"
              className="btn btn-ghost btn-icon btn-danger"
              style={{ marginTop: 28 }}
              aria-label={`Pflichtfeld ${i + 1} entfernen`}
              onClick={() => {
                onChange(rows.filter((r) => r.key !== row.key));
                requestAnimationFrame(() => add.current?.focus());
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}
        {rows.length < PFLICHTFELDER_MAX ? (
          <div>
            <button type="button" ref={add} className="btn" onClick={append}>
              <Icon name="plus" size={16} /> Pflichtfeld hinzufügen
            </button>
          </div>
        ) : (
          <p className="small muted" style={{ margin: 0 }}>
            Höchstens {PFLICHTFELDER_MAX} Pflichtfelder je Artikel.
          </p>
        )}
      </div>
    </EinklappAbschnitt>
  );
}
