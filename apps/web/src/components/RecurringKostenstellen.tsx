import { groupedQuoteLineNumbers } from "@haben/core";
import { type Dispatch, type SetStateAction, useState } from "react";
import { updateEditorLine } from "../lib/editor-lines.ts";
import type { Kostenvorgabe } from "../lib/marken-kostenstellen.ts";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { Rechnungskostenstelle } from "./InvoiceEditorKostenstellen.tsx";
import type { KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import type { FormState } from "./RecurringFormParts.tsx";
import type { LineState } from "./RecurringLines.tsx";

/** Wert des Eintrags „Wie Markenprofil“ in der Auswahl; gespeichert wird nichts (undefined) */
const WIE_PROFIL = "profil";

/**
 * Je Position wie auf der Rechnung. Eine ohne eigene Wahl folgt dem Markenprofil (#245) und bekommt dessen Kostenstellen bei
 * jedem Lauf; „Ohne Kostenstelle“ hält fest, dass sie keine haben soll.
 */
export function SerienKostenstellen({
  v,
  kostenstellen,
  lines,
  setLines,
  vorgabe,
}: {
  v: FormState;
  kostenstellen: readonly KostenstellenWahlwert[];
  lines: readonly LineState[];
  setLines: Dispatch<SetStateAction<LineState[]>>;
  /** Kostenstellen des Markenprofils */
  vorgabe: Kostenvorgabe;
}) {
  const [offen, setOffen] = useState<boolean | null>(null);
  const kost = ({ kost1Id = vorgabe.defaultKost1Id, kost2Id = vorgabe.defaultKost2Id }: LineState) => ({ kost1Id, kost2Id });
  const zugeordnet = lines.map(kost).filter(({ kost1Id, kost2Id }) => kost1Id || kost2Id).length;
  if (offen === null && zugeordnet === 0 && !kostenstellen.some((k) => !k.archivedAt)) return null;
  const nummern = groupedQuoteLineNumbers(lines, v.groupedNumbering);
  return (
    <EinklappAbschnitt
      id="serie-kostenstellen"
      titel="Kostenstellen je Position"
      kurz={zugeordnet ? `${zugeordnet} zugeordnet` : undefined}
      offen={offen === true}
      onOffen={setOffen}
      ebene={2}
    >
      {lines.map((zeile, i) => (
        <div className="form-row cols-2" key={zeile.key}>
          {(["kost1", "kost2"] as const).map((dimension) => {
            const feld = `${dimension}Id` as const;
            const vomProfil = kostenstellen.find((k) => k.id === (dimension === "kost1" ? vorgabe.defaultKost1Id : vorgabe.defaultKost2Id));
            return (
              <Rechnungskostenstelle
                key={feld}
                kostenstellen={kostenstellen}
                dimension={dimension}
                label={`${dimension.toUpperCase()} Position ${nummern[i]}`}
                zuerst={vomProfil ? [{ value: WIE_PROFIL, label: `Wie Markenprofil: ${vomProfil.code} ${vomProfil.name}` }] : []}
                value={vomProfil && zeile[feld] === undefined ? WIE_PROFIL : (zeile[feld] ?? "")}
                onChange={(id) => {
                  const wahl = { [feld]: id === WIE_PROFIL ? undefined : id || null };
                  setLines((prev) => prev.map((line) => (line.key === zeile.key ? updateEditorLine(line, wahl) : line)));
                }}
              />
            );
          })}
        </div>
      ))}
    </EinklappAbschnitt>
  );
}
