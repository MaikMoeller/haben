import { Field } from "./Field.tsx";
import type { Preview } from "./CsvPreviewCard.tsx";
import { Select } from "./Select.tsx";

/* Zuordnung der Spalten beim CSV-Import (docs/csv-import.md); nach jeder Änderung rechnet die Vorschau neu */

type Change = { mapping: Record<string, number | null> } | { vehicleId: string };

/** Fahrten ohne Spalte für das Kennzeichen gehören alle zu einem Fahrzeug (docs/csv-import-fahrten.md) */
function VehicleField({ vehicle, busy, onChange }: { vehicle: NonNullable<Preview["vehicle"]>; busy: boolean; onChange: (change: Change) => void }) {
  return (
    <Field label="Fahrzeug" hint="Gilt für alle Fahrten der Datei" error={vehicle.selected === null && "Wähle das Fahrzeug für diese Fahrten."}>
      {(control) => (
        <Select
          {...control}
          value={vehicle.selected}
          placeholder="Fahrzeug wählen"
          disabled={busy}
          onChange={(vehicleId) => onChange({ vehicleId })}
          options={vehicle.options.map(({ id, label }) => ({ value: id, label }))}
        />
      )}
    </Field>
  );
}

export function CsvMappingCard({ preview, busy, onChange }: { preview: Preview; busy: boolean; onChange: (change: Change) => void }) {
  return (
    <section className="card stack" aria-labelledby="csv-mapping-heading">
      <h2 id="csv-mapping-heading">Spalten zuordnen</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Erkannt: {preview.encoding}, {preview.delimiter}, {preview.header.length} Spalten. Haben schlägt die Zuordnung nach den Spaltennamen vor; ändere sie
        hier, die Vorschau rechnet neu.
      </p>
      <div className="form-grid">
        {preview.vehicle && preview.vehicle.options.length > 0 && <VehicleField vehicle={preview.vehicle} busy={busy} onChange={onChange} />}
        {preview.fields.map((field) => (
          <Field label={field.label} hint={field.hint} key={field.key}>
            {(control) => (
              <select
                {...control}
                value={preview.mapping[field.key] ?? ""}
                disabled={busy}
                onChange={(e) => onChange({ mapping: { ...preview.mapping, [field.key]: e.target.value === "" ? null : Number(e.target.value) } })}
              >
                <option value="">– nicht übernehmen –</option>
                {preview.header.map((name, index) => (
                  <option key={index} value={index}>
                    {name || `Spalte ${index + 1}`}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ))}
      </div>
    </section>
  );
}
