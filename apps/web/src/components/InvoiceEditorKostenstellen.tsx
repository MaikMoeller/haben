import { useState } from "react";
import { istAnzahlung } from "../lib/marken-kostenstellen.ts";
import { positionNumbers } from "./QuoteLines.tsx";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { Field } from "./Field.tsx";
import { kostenstellenEintraege, type KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import { Select, type SelectOption } from "./Select.tsx";
import type { InvoiceEditorModel } from "./use-invoice-editor.ts";

const felder = [
  { dimension: "kost1", position: "kost1Id", vorgabe: "defaultKost1Id" },
  { dimension: "kost2", position: "kost2Id", vorgabe: "defaultKost2Id" },
] as const;

export function InvoiceEditorKostenstellen({ editor }: { editor: InvoiceEditorModel }) {
  const [abschnitt, setAbschnitt] = useState<"unbenutzt" | "offen" | "geschlossen">("unbenutzt");
  const { quote, kind, variant, advanceType, replaces, lines, kostenstellen, kostenvorgabe, setKostenvorgabe, groupedNumbering } = editor;
  const anzahlung = kind === "rechnung" && istAnzahlung({ variant, advanceType });
  const setzbar = !anzahlung && !replaces;
  const positionMitZuordnung = lines.some((line) => line.kost1Id || line.kost2Id);
  const hatVorgabe = Boolean(kostenvorgabe.defaultKost1Id || kostenvorgabe.defaultKost2Id);
  // Ein bereits geöffneter Abschnitt bleibt erreichbar, auch wenn gerade die letzte Zuordnung entfällt.
  if (quote || (abschnitt === "unbenutzt" && !positionMitZuordnung && !hatVorgabe && (!setzbar || !kostenstellen.some((k) => !k.archivedAt)))) return null;

  const nummern = positionNumbers(lines, false, groupedNumbering);
  const aktiv = (id: string | null) => (kostenstellen.some((k) => k.id === id && !k.archivedAt) ? id : null);
  const vorgaben = {
    defaultKost1Id: aktiv(kostenvorgabe.defaultKost1Id),
    defaultKost2Id: aktiv(kostenvorgabe.defaultKost2Id),
  };
  const leerePositionen = setzbar && felder.some(({ position, vorgabe }) => vorgaben[vorgabe] && lines.some((line) => line[position] === null));
  function leereVorbelegen() {
    editor.setLines((prev) =>
      prev.map((line) => ({
        ...line,
        kost1Id: line.kost1Id ?? vorgaben.defaultKost1Id,
        kost2Id: line.kost2Id ?? vorgaben.defaultKost2Id,
      })),
    );
    editor.setDirty(true);
  }

  return (
    <EinklappAbschnitt
      id="rechnungs-kostenstellen"
      titel="Kostenstellen"
      kurz={vorgaben.defaultKost1Id || vorgaben.defaultKost2Id ? "Vorbelegt" : undefined}
      offen={abschnitt === "offen"}
      onOffen={(offen) => setAbschnitt(offen ? "offen" : "geschlossen")}
    >
      <div className="form-row cols-2">
        {felder.map(({ dimension, vorgabe }) => (
          <Rechnungskostenstelle
            key={dimension}
            kostenstellen={setzbar ? kostenstellen : kostenstellen.filter((k) => k.id === kostenvorgabe[vorgabe])}
            dimension={dimension}
            label={`${dimension.toUpperCase()} für neue Positionen`}
            value={kostenvorgabe[vorgabe] ?? ""}
            disabled={Boolean(replaces)}
            onChange={(id) => setKostenvorgabe({ ...kostenvorgabe, [vorgabe]: id || null })}
          />
        ))}
      </div>
      {leerePositionen && (
        <div className="actions">
          <button type="button" className="btn btn-sm" onClick={leereVorbelegen}>
            Positionen ohne Zuordnung vorbelegen
          </button>
        </div>
      )}
      {anzahlung && <p className="field-hint">Entferne die Zuordnungen für diese Anforderung und wähle sie an der Schlussleistung.</p>}
      {lines.map((line, i) => (
        <div className="form-row cols-2" key={line.key}>
          {felder.map(({ dimension, position, vorgabe }) => {
            const id = line[position] === undefined ? vorgaben[vorgabe] : line[position];
            return (
              <Rechnungskostenstelle
                key={dimension}
                kostenstellen={setzbar ? kostenstellen : kostenstellen.filter((k) => k.id === id)}
                dimension={dimension}
                label={`${dimension.toUpperCase()} Position ${nummern[i]}`}
                value={id ?? ""}
                disabled={Boolean(replaces)}
                onChange={(wert) => editor.updateLine(line.key, { [position]: wert || null })}
              />
            );
          })}
        </div>
      ))}
    </EinklappAbschnitt>
  );
}

export function Rechnungskostenstelle({
  kostenstellen,
  dimension,
  label,
  value,
  zuerst = [],
  disabled,
  onChange,
}: {
  kostenstellen: readonly KostenstellenWahlwert[];
  dimension: KostenstellenWahlwert["dimension"];
  label: string;
  value: string;
  /** Einträge vor den Kostenstellen */
  zuerst?: readonly SelectOption[];
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  const [geleert, setGeleert] = useState(false);
  const options = [...zuerst, ...kostenstellenEintraege(kostenstellen, value, dimension)];
  if (options.length === 1 && !geleert) return null;
  return (
    <Field label={label}>
      {(control) => (
        <Select
          {...control}
          options={options}
          value={value}
          disabled={disabled}
          onChange={(id) => {
            if (!id) setGeleert(true);
            onChange(id);
          }}
        />
      )}
    </Field>
  );
}
