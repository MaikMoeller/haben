import type { Zeitraum } from "@haben/core";
import { useState } from "react";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { ERSTES_DATUM, LETZTES_DATUM } from "../lib/jahre.ts";
import { DatumFeld } from "./DatumFeld.tsx";
import { Field } from "./Field.tsx";

/** Von und bis unter dem Seitenkopf, wenn dort „Von–bis“ gewählt ist (BWA, Kostenstellen) */
export function FreierZeitraum({ zeitraum, onChange }: { zeitraum: Zeitraum; onChange: (z: Zeitraum) => void }) {
  const [verdreht, setVerdreht] = useState(false);
  const grenzen = { min: ERSTES_DATUM, max: LETZTES_DATUM, required: true };
  return (
    <form
      noValidate
      className="card form-row cols-3 align-end"
      aria-label="Freier Zeitraum"
      // Nach einer Änderung gilt die Meldung zur Reihenfolge nicht mehr
      onChange={() => setVerdreht(false)}
      onSubmit={nachPruefung((e) => {
        e.preventDefault();
        const daten = new FormData(e.currentTarget);
        const von = String(daten.get("von"));
        const bis = String(daten.get("bis"));
        setVerdreht(von > bis);
        if (von && bis && von <= bis) onChange({ von, bis });
      })}
    >
      <Field label="Von">{(control) => <DatumFeld {...control} {...grenzen} name="von" defaultValue={zeitraum.von} />}</Field>
      <Field label="Bis" error={verdreht ? "Bis liegt vor Von." : null} announceError>
        {(control) => <DatumFeld {...control} {...grenzen} name="bis" defaultValue={zeitraum.bis} />}
      </Field>
      <div>
        <button type="submit" className="btn">
          Anzeigen
        </button>
      </div>
    </form>
  );
}
