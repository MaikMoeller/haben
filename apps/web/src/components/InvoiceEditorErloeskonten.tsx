import { useState } from "react";
import { erloeskontoEltern } from "../lib/erloeskonten.ts";
import { EigenesKontoWahl } from "./EigenesKontoWahl.tsx";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { positionNumbers } from "./QuoteLines.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

/** Eigenes Erlöskonto je Position (#1281); ohne ein wählbares Konto steht der Abschnitt nicht da */
export function InvoiceEditorErloeskonten({ editor }: { editor: InvoiceEditorModel }) {
  const [offen, setOffen] = useState(false);
  const { quote, replaces, lines, parsed, erloeskonten, groupedNumbering } = editor;
  const nummern = positionNumbers(lines, false, groupedNumbering);
  const felder = lines.flatMap((line, i) => {
    if (line.kaution) return [];
    const eltern = erloeskontoEltern(editor, line.taxRate);
    const value = parsed[i]!.ownAccountId ?? "";
    const wahl = erloeskonten.some((k) => k.parentCategory === eltern && (!k.archived || k.id === value));
    return eltern && wahl ? [{ line, eltern, value, nummer: nummern[i] }] : [];
  });
  if (quote) return null;
  const weggefallen = lines.flatMap((line, i) => (!line.kaution && line.ownAccountId && !parsed[i]!.ownAccountId ? [nummern[i]] : []));
  const positionen = weggefallen.length === 1 ? "Position" : "den Positionen";
  const gewaehlt = felder.filter(({ value }) => value).length;

  return (
    <>
      {/* Steht immer da: Eine Live-Region sagt nur an, was sich danach in ihr ändert (Field.tsx) */}
      <p className="field-hint" aria-live="polite" style={{ margin: 0 }}>
        {weggefallen.length > 0 &&
          `Das Erlöskonto von ${positionen} ${weggefallen.join(", ")} passt nicht mehr zu Steuer oder Rechnungsart. Gebucht wird auf das Standardkonto.`}
      </p>
      {felder.length > 0 && (
        <EinklappAbschnitt
          id="rechnungs-erloeskonten"
          titel="Erlöskonten"
          kurz={gewaehlt ? `${gewaehlt} mit eigenem Konto` : undefined}
          offen={offen}
          onOffen={setOffen}
        >
          <p className="field-hint" style={{ margin: 0 }}>
            {replaces
              ? "Die Erlöskonten stammen aus der ersetzten Rechnung und bleiben fest."
              : "Wähle ein eigenes Erlöskonto, wenn eine Position getrennt gebucht werden soll. Umsatzsteuer und EÜR ändern sich dadurch nicht."}
          </p>
          <div className="form-row cols-2">
            {felder.map(({ line, eltern, value, nummer }) => (
              <EigenesKontoWahl
                key={line.key}
                label={`Erlöskonto Position ${nummer}`}
                leer="Standardkonto"
                hint={line.description.trim() || null}
                accounts={erloeskonten}
                category={eltern}
                value={value}
                disabled={Boolean(replaces)}
                onChange={(id) => editor.updateLine(line.key, { ownAccountId: id || null })}
              />
            ))}
          </div>
        </EinklappAbschnitt>
      )}
    </>
  );
}
