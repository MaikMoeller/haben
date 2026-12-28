import type { KontaktReferenzen } from "../lib/referenzen.ts";
import { REFERENZ_MAX } from "../lib/referenzen.ts";
import { Field } from "./Field.tsx";

/** Bestellung (BT-13) und Vertrag (BT-12) als Vorgabe für neue Belege und Vorlagen des Kunden (#688), etwa bei einer Rahmenbestellung */
export function KontaktReferenzFelder({ value, onChange }: { value: KontaktReferenzen; onChange: (value: KontaktReferenzen) => void }) {
  const feld = (name: keyof KontaktReferenzen, label: string, hint: string) => (
    <Field label={label} hint={hint}>
      {(control) => (
        <input
          {...control}
          name={name}
          value={value[name]}
          onChange={(e) => onChange({ ...value, [name]: e.target.value })}
          maxLength={REFERENZ_MAX}
          placeholder="optional"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
        />
      )}
    </Field>
  );
  return (
    <>
      {feld(
        "buyerOrderReference",
        "Bestellnummer des Kunden",
        "Nur bei einer Rahmenbestellung: Vorgabe für neue Rechnungen, Angebote und Vorlagen, im Beleg änderbar (BT-13).",
      )}
      {feld("contractReference", "Vertragsnummer", "Vorgabe für neue Rechnungen, Angebote und Vorlagen, im Beleg änderbar (BT-12).")}
    </>
  );
}
