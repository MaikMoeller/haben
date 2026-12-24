import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

export interface MarkenprofilOption {
  id: string;
  name: string;
  isDefault: boolean;
}

/**
 * Wofür eine Vorlage oder ein Text gilt (#245): für alle Marken oder nur für ein Markenprofil. Steht erst da, wenn es
 * etwas zu wählen gibt; `value` null = für alle Marken. `eigenes` nennt je Profil, was es schon selbst festlegt.
 */
export function MarkenprofilWahl({
  profile,
  value,
  onChange,
  hint,
  eigenes,
  style,
}: {
  profile: readonly MarkenprofilOption[];
  value: string | null;
  onChange: (profil: string | null) => void;
  hint?: string;
  eigenes?: (id: string) => string | undefined;
  style?: React.CSSProperties;
}) {
  return (
    <Field label="Markenprofil" hint={hint} announceHint style={style}>
      {(control) => (
        <Select
          {...control}
          value={value ?? ""}
          options={[
            { value: "", label: "Alle Marken" },
            ...profile.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (Standard)` : p.name, description: eigenes?.(p.id) })),
          ]}
          onChange={(id) => onChange(id || null)}
        />
      )}
    </Field>
  );
}
