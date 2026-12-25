import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

/** Auswahl eines Markenprofils (#245) in der Filterleiste einer Liste; steht erst ab zwei Profilen da */
export function MarkenprofilFilter({
  profile,
  gewaehlt,
  onWahl,
}: {
  profile: readonly { id: string; name: string; isDefault: boolean }[];
  /** Eine unbekannte Id filtert nicht */
  gewaehlt: string | undefined;
  onWahl: (id: string | undefined) => void;
}) {
  return (
    <Field label="Markenprofil" hideLabel>
      {(control) => (
        <Select
          {...control}
          value={profile.some((p) => p.id === gewaehlt) ? gewaehlt! : ""}
          options={[{ value: "", label: "Alle Markenprofile" }, ...profile.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (Standard)` : p.name }))]}
          onChange={(value) => onWahl(value || undefined)}
        />
      )}
    </Field>
  );
}
