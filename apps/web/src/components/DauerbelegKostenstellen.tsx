import { PRIVATENTNAHME } from "@haben/core";
import { useState } from "react";
import type { Betragszeile } from "../lib/betragszeile.ts";
import { dauerbelegUnterzeile } from "../lib/dauerbeleg.ts";
import { Field } from "./Field.tsx";
import { kostenstellenEintraege, type KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import { Select } from "./Select.tsx";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";

const dimensionen = ["kost1", "kost2"] as const;

export function DauerbelegKostenstellen({
  kostenstellen,
  amounts,
  updateKostenstelle,
}: {
  kostenstellen: readonly KostenstellenWahlwert[];
  amounts: readonly Betragszeile[];
  updateKostenstelle: (key: number, feld: "kost1Id" | "kost2Id", id: string | null) => void;
}) {
  const [offen, onOffen] = useState(false);
  // Bis zum Neuaufbau des Formulars bleiben Feld und Abschnitt erhalten, damit beim Leeren und Zuklappen der Fokus bleibt.
  const [geleert, setGeleert] = useState<{ key: number; feld: "kost1Id" | "kost2Id" } | null>(null);
  const zugeordnet = amounts.filter((a) => a.kost1Id || a.kost2Id);
  const erlaubt = (a: Betragszeile) => a.category !== PRIVATENTNAHME && a.category !== "einfuhrumsatzsteuer";
  const geradeGeleert = amounts.some((a) => a.key === geleert?.key);
  if (zugeordnet.length === 0 && !geradeGeleert && (!kostenstellen.some((k) => !k.archivedAt) || !amounts.some(erlaubt))) return null;
  return (
    <EinklappAbschnitt
      id="dauerbeleg-kostenstellen"
      titel="Kostenstellen je Position"
      kurz={zugeordnet.length ? `${zugeordnet.length} zugeordnet` : undefined}
      offen={offen}
      onOffen={onOffen}
      ebene={2}
    >
      {amounts
        .filter((a) => !dauerbelegUnterzeile(a))
        .map((a, index) => {
          const zuweisbar = erlaubt(a);
          if (!zuweisbar && !a.kost1Id && !a.kost2Id && a.key !== geleert?.key) return null;
          return (
            <div className="form-row cols-2" key={a.key}>
              {!zuweisbar && (a.kost1Id || a.kost2Id) && <p className="field-hint">Entferne die Zuordnung für diese Position.</p>}
              {dimensionen.map((dimension) => {
                const feld = `${dimension}Id` as const;
                const value = a[feld] ?? "";
                const options = kostenstellenEintraege(zuweisbar ? kostenstellen : kostenstellen.filter((k) => k.id === value), value, dimension);
                if (options.length === 1 && (a.key !== geleert?.key || feld !== geleert.feld)) return null;
                return (
                  <Field key={dimension} label={`${dimension.toUpperCase()} Position ${index + 1}`}>
                    {(control) => (
                      <Select
                        {...control}
                        options={options}
                        value={value}
                        onChange={(id) => {
                          if (!id && (!zuweisbar || (options.length === 2 && options[1]?.disabledReason))) setGeleert({ key: a.key, feld });
                          updateKostenstelle(a.key, feld, id || null);
                        }}
                      />
                    )}
                  </Field>
                );
              })}
            </div>
          );
        })}
    </EinklappAbschnitt>
  );
}
