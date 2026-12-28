import { KUNDENART_KEYS, KUNDENARTEN, type Kundenart } from "@haben/core";
import { useState } from "react";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

const OPTIONEN = KUNDENART_KEYS.map((value) => ({ value, label: KUNDENARTEN[value] }));

/**
 * Kundenart (#781), nur bei Kunden; die Auswahl schickt keinen Formularwert, daher das versteckte Feld. Die Rolle prüft das
 * Feld selbst: Wer „Kunde“ kurz abwählt, hat danach noch dieselbe Auswahl vor sich.
 */
export function ContactKundenart({ istKunde, initial, onGeaendert }: { istKunde: boolean; initial: Kundenart; onGeaendert: () => void }) {
  const [kundenart, setKundenart] = useState(initial);
  if (!istKunde) return null;
  return (
    <>
      <Field label="Kundenart" hint="Privatperson oder Rechtsform des Kunden. Ein Angebot hält sie beim Festschreiben fest.">
        {(control) => (
          <Select
            {...control}
            value={kundenart}
            options={OPTIONEN}
            onChange={(value) => {
              setKundenart(value as Kundenart);
              onGeaendert();
            }}
          />
        )}
      </Field>
      <input type="hidden" name="kundenart" value={kundenart} />
    </>
  );
}
