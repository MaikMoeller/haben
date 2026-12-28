import { type Belegart, belegartWorte, formatCurrency, type PriceMode } from "@haben/core";
import { useState } from "react";
import type { CorrectionSelection } from "../server/modules/rechnungen/index.ts";
import { KorrekturAuswahl, type KorrekturPosition } from "./KorrekturAuswahl.tsx";
import { MoreActionsMenu, type ActionMenuItem } from "./MoreActionsMenu.tsx";

type Props = {
  /** Belegart, die Storno oder Korrektur ändert */
  art?: Belegart;
  busy: boolean;
  positionen: KorrekturPosition[];
  waehrung: string;
  preise: PriceMode;
  rest: { gross: number; problem: string | null } | null;
  /** Warum sich die Rechnung nicht korrigieren lässt; null = frei */
  gesperrt?: string | null;
  onCancel: () => void;
  onCorrect: (selection?: CorrectionSelection) => void;
};

function KorrekturKnopf({ busy, positionen, waehrung, preise, rest, gesperrt, onCorrect }: Props) {
  const [auswahl, setAuswahl] = useState(false);
  const anlegen = (
    <button type="button" className="btn" onClick={() => onCorrect()} disabled={busy || !!gesperrt} aria-describedby="amend-correct-hint">
      Rechnungskorrektur anlegen
    </button>
  );
  if (gesperrt || (!rest && positionen.length < 2)) return anlegen;
  const items: ActionMenuItem[] = [{ key: "positionen", label: "Positionen auswählen", disabled: busy, onSelect: () => setAuswahl(true) }];
  if (rest)
    items.push({
      key: "rest",
      label: "Gesamten Restbetrag korrigieren",
      hinweis: rest.problem ?? `${formatCurrency(rest.gross, waehrung)} brutto nach Abschlägen und Korrekturen`,
      beschreibung: rest.problem ? "amend-correct-hint" : undefined,
      disabled: busy || !!rest.problem,
      onSelect: () => onCorrect({ kind: "rest" }),
    });
  return (
    <>
      <div className="split-btn">
        {anlegen}
        <MoreActionsMenu label="Weitere Korrekturmöglichkeiten" icon="chevron-down" items={items} schwebend />
      </div>
      {auswahl && (
        <KorrekturAuswahl
          positionen={positionen}
          waehrung={waehrung}
          preise={preise}
          schliessen={() => setAuswahl(false)}
          uebernehmen={(lineIds) => {
            setAuswahl(false);
            onCorrect({ kind: "positionen", lineIds });
          }}
        />
      )}
    </>
  );
}

function korrekturHinweis({ art, rest, gesperrt, positionen }: Props) {
  if (gesperrt) return gesperrt;
  if (rest?.problem) return `Über den Pfeil wählst du einzelne Positionen. Die Abschläge bleiben abgezogen. ${rest.problem}`;
  if (rest) return "Über den Pfeil wählst du einzelne Positionen oder den gesamten Restbetrag. Die Abschläge bleiben abgezogen.";
  const auswahl = positionen.length > 1 ? "Über den Pfeil wählst du einzelne Positionen." : "Passe den Entwurf an.";
  return `Mindert den Betrag. ${auswahl} Um eine unbezahlte ${belegartWorte(art).wort} ganz aufzuheben, nimm das Storno.`;
}

/**
 * Die zwei Wege, eine festgeschriebene Rechnung zu ändern: Storno und Rechnungskorrektur. Unter jedem Knopf steht, was er
 * tut, und gehört per aria-describedby dazu; die Namen der Knöpfe bleiben (E2E, Suchwörter).
 */
export function KorrekturAktionen(props: Props) {
  const { busy, onCancel } = props;
  return (
    <div className="actions">
      <div className="korrektur-aktion">
        <button type="button" className="btn btn-danger" onClick={onCancel} disabled={busy} aria-describedby="amend-cancel-hint">
          Stornieren
        </button>
        <p id="amend-cancel-hint" className="field-hint">
          Hebt die {belegartWorte(props.art).wort} ganz auf: Es entsteht eine Stornorechnung mit neuer Nummer. Festgeschriebene Korrekturen werden mit
          storniert.
        </p>
      </div>
      <div className="korrektur-aktion">
        <KorrekturKnopf {...props} />
        <p id="amend-correct-hint" className="field-hint">
          {korrekturHinweis(props)}
        </p>
      </div>
    </div>
  );
}
