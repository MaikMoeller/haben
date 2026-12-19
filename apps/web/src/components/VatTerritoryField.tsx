import { VAT_TERRITORIES, vatTerritoriesFor, type VatTerritory } from "@haben/core";
import { Field } from "./Field.tsx";

export function VatTerritoryField({
  country,
  value,
  onChange,
  label = "Umsatzsteuerliches Sondergebiet",
  disabled,
}: {
  country: string;
  value: VatTerritory | null | undefined;
  onChange: (value: VatTerritory | null) => void;
  label?: string;
  disabled?: boolean;
}) {
  const options = vatTerritoriesFor(country);
  if (!options.length) return null;
  return (
    <Field label={label} hint="Nur angeben, wenn der Ort tatsächlich im Sondergebiet liegt.">
      {(control) => (
        <select
          {...control}
          name="vatTerritory"
          value={value ?? ""}
          disabled={disabled}
          onChange={(event) => onChange(options.find((id) => id === event.target.value) ?? null)}
        >
          <option value="">Keine manuelle Angabe</option>
          {options.map((id) => (
            <option key={id} value={id}>
              {VAT_TERRITORIES[id].name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
