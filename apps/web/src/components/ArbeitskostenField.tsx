import { useId, useState } from "react";
import type { LineState } from "../lib/editor-lines.ts";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

/** Auswahl nach § 35a EStG (#712), gleich in Position und Artikel; „Teils Arbeit“ mit einem Feld für den Anteil (#3620) */
export const ARBEITSKOSTEN_OPTIONEN = [
  ["nein", "Material und Sonstiges"],
  ["teils", "Teils Arbeit"],
  ["ja", "Arbeit, Maschinen, Fahrt"],
] as const;

export type KostenWahl = (typeof ARBEITSKOSTEN_OPTIONEN)[number][0];
export type Kosten = Pick<LineState, "arbeitskosten" | "arbeitsanteil">;

export function kostenWahl({ arbeitskosten, arbeitsanteil }: Kosten): KostenWahl {
  if (!arbeitskosten) return "nein";
  return arbeitsanteil === null ? "ja" : "teils";
}

export const kostenPatch = (wahl: KostenWahl): Kosten => ({ arbeitskosten: wahl !== "nein", arbeitsanteil: wahl === "teils" ? "" : null });

/** Beide Formen, weil eine Zahl ohne „%“ als Betrag gilt, wie beim Rabatt */
export const ANTEIL_PLATZHALTER = "60 % / 24 €";

/**
 * Schalter „Anteil ausweisen“ über Positionen mit Kennzeichen arbeitskosten, für Rechnung, Angebot und wiederkehrende
 * Rechnung: an, sobald eine Position das Kennzeichen trägt (auch aus einem Artikel), damit der Satz nie unbemerkt auf dem
 * Blatt steht; aus nimmt es allen Positionen. Haben kennt kein Merkmal „Privatkunde“.
 */
export function useArbeitskostenSchalter<L extends Kosten & { kaution?: boolean }>(
  lines: L[],
  setLines: (update: (prev: L[]) => L[]) => void,
): [boolean, (on: boolean) => void] {
  const [schalter, setSchalter] = useState(false);
  const an = schalter || lines.some((line) => line.arbeitskosten && !line.kaution);
  const setAn = (on: boolean) => {
    setSchalter(on);
    if (!on) setLines((prev) => prev.map((line) => (line.arbeitskosten ? { ...line, ...kostenPatch("nein") } : line)));
  };
  return [an, setAn];
}

export function ArbeitskostenField({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  const hintId = useId();
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} aria-describedby={hintId} />
        Anteil der Arbeits-, Maschinen- und Fahrtkosten ausweisen (§ 35a EStG)
      </label>
      <span id={hintId} className="field-hint">
        Für Privatkunden, die Handwerkerleistungen oder haushaltsnahe Dienstleistungen absetzen. Je Position wählst du Material, Arbeit oder einen Teil davon;
        die Summe der Arbeit steht unter den Summen im PDF und in der E-Rechnung. Artikel bringen ihre Vorgabe mit.
      </span>
    </div>
  );
}

/**
 * Kosten der Position für § 35a EStG; steht wie die Art im Angebot hinter der Bezeichnung. Bei „Teils Arbeit“ kommt im selben
 * Rahmen das Feld für den Anteil dazu (#3620). Der Rahmen bleibt dasselbe Element, damit die Auswahl beim Wechsel den Fokus behält.
 */
export function ArbeitskostenZelle({
  nummer,
  line,
  error,
  onChange,
}: {
  nummer: string;
  line: Kosten;
  /** Meldung zum Arbeitsanteil */
  error: string | undefined;
  onChange: (patch: Partial<Kosten>) => void;
}) {
  const wahl = kostenWahl(line);
  const teils = wahl === "teils";
  return (
    <Field className="line-cell" label="§ 35a EStG" hint={teils && "Prozent oder Betrag je Einheit"} error={error}>
      {({ id, ...meldung }) => (
        <span
          className={teils ? "combo-field combo-anteil" : undefined}
          {...(teils ? { role: "group", "aria-label": `Kosten und Arbeitsanteil Position ${nummer}` } : {})}
        >
          <Select
            id={id}
            className="line-kind"
            label={`Kosten der Position ${nummer} für § 35a EStG`}
            value={wahl}
            options={ARBEITSKOSTEN_OPTIONEN.map(([value, label]) => ({ value, label }))}
            onChange={(next) => next !== wahl && onChange(kostenPatch(next as KostenWahl))}
          />
          {teils && (
            <input
              {...meldung}
              className="num"
              value={line.arbeitsanteil ?? ""}
              placeholder={ANTEIL_PLATZHALTER}
              autoComplete="off"
              aria-label={`Arbeitsanteil Position ${nummer}, Prozent oder Betrag je Einheit`}
              onChange={(event) => onChange({ arbeitsanteil: event.target.value })}
            />
          )}
        </span>
      )}
    </Field>
  );
}
