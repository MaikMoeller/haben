import type { Zeitraum } from "@haben/core";
import { useEffect, useRef, useState } from "react";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { ERSTES_DATUM, freierZeitraumFehler, LETZTES_DATUM } from "../lib/jahre.ts";
import { DatumFeld } from "./DatumFeld.tsx";
import { Field } from "./Field.tsx";

interface FreierZeitraumProps {
  zeitraum: Zeitraum;
  onChange: (z: Zeitraum) => void;
  /** So viele Kalenderjahre darf der Zeitraum höchstens berühren; ohne Angabe keine Grenze */
  hoechstensJahre?: number;
  /** Ändert sich `zeitraum`, etwa nach „Zurück“, zeigen die Felder ihn; anders als mit einem `key` bleibt der Fokus stehen */
  folgtAdresse?: boolean;
}

/** Von und bis unter dem Seitenkopf, wenn dort „Von–bis“ gewählt ist (BWA, Kostenstellen, Kunden) */
export function FreierZeitraum({ zeitraum, onChange, hoechstensJahre, folgtAdresse = false }: FreierZeitraumProps) {
  const [fehler, setFehler] = useState<string | null>(null);
  const formular = useRef<HTMLFormElement>(null);
  const gezeigt = useRef(zeitraum);
  const { von, bis } = zeitraum;
  useEffect(() => {
    if (!folgtAdresse || (gezeigt.current.von === von && gezeigt.current.bis === bis)) return;
    gezeigt.current = { von, bis };
    // Danach zählt in den Feldern wieder defaultValue (DatumFeld)
    formular.current?.reset();
    setFehler(null);
  }, [folgtAdresse, von, bis]);
  const grenzen = { min: ERSTES_DATUM, max: LETZTES_DATUM, required: true };
  return (
    <form
      ref={formular}
      noValidate
      className="card form-row cols-3 align-end"
      aria-label="Freier Zeitraum"
      // Nach einer Änderung gilt die Meldung nicht mehr
      onChange={() => setFehler(null)}
      onSubmit={nachPruefung((e) => {
        e.preventDefault();
        const daten = new FormData(e.currentTarget);
        const neu = { von: String(daten.get("von")), bis: String(daten.get("bis")) };
        const neuerFehler = freierZeitraumFehler(neu, hoechstensJahre);
        setFehler(neuerFehler);
        if (neu.von && neu.bis && !neuerFehler) onChange(neu);
      })}
    >
      <Field label="Von">{(control) => <DatumFeld {...control} {...grenzen} name="von" defaultValue={von} />}</Field>
      <Field label="Bis" error={fehler} announceError>
        {(control) => <DatumFeld {...control} {...grenzen} name="bis" defaultValue={bis} />}
      </Field>
      <div>
        <button type="submit" className="btn">
          Anzeigen
        </button>
      </div>
    </form>
  );
}
