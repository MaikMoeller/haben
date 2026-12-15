import { type Cents, formatDecimal } from "@haben/core";
import { useState } from "react";
import { flaecheZeileFehler, type FlaecheText } from "../lib/flaeche.ts";
import { Field } from "./Field.tsx";
import { FlaecheBlock } from "./FlaecheBlock.tsx";
import { Icon } from "./Icon.tsx";
import type { ActionMenuItem } from "./MoreActionsMenu.tsx";

/*
 * Die Unterzeile „davon privat nach Fläche“ an einer Position des Dauerbelegs (#2812): dieselben Felder wie am Beleg
 * (FlaecheBlock) mit dem × zum Entfernen, daneben die Entnahme, die aus dem Satz folgt. Die Entnahme rechnet das Formular
 * beim Speichern aus denselben Zahlen; hier steht sie, damit man vorher sieht, was entsteht.
 */

/**
 * Der Menüpunkt „Privatanteil nach Fläche“ an einer Position (#2721, #2812): Steht darunter schon eine Fläche, ist er
 * gesperrt und sagt das, ebenso bei einer Kategorie ohne Räume. Eine Entnahme nach Prozent macht er zur Zeile nach Fläche,
 * statt eine zweite anzulegen (`anteilMitFlaeche`); auch das steht als Hinweis daran. Er steht im Menü ⋯ der Position
 * (LineActions), auch gesperrt: So hat jede Position ihr ⋯, und die Linie springt nicht mit der Kategorie (#355).
 */
export const flaecheMenuePunkt = ({
  moeglich,
  flaeche,
  entnahme,
  hinzufuegen,
}: {
  /** Die Kategorie hat Räume: Miete oder häusliches Arbeitszimmer (flaecheMoeglich) */
  moeglich: boolean;
  /** Unter der Position steht schon eine Zeile nach Fläche */
  flaeche: boolean;
  /** Unter der Position steht eine Entnahme nach Prozent, die die Fläche ersetzt */
  entnahme: boolean;
  hinzufuegen: () => void;
}): ActionMenuItem => ({
  key: "flaeche",
  label: "Privatanteil nach Fläche",
  disabled: !moeglich || flaeche,
  hinweis: !moeglich
    ? "Nur bei Miete und Arbeitszimmer"
    : flaeche
      ? "Steht schon als Zeile darunter"
      : entnahme
        ? "Ersetzt den Privatanteil darunter"
        : undefined,
  onSelect: hinzufuegen,
});

export function DauerbelegFlaeche({
  id,
  flaeche,
  nummer,
  kategorie,
  entnahme,
  basis,
  fehler,
  entfernen,
  onAendern,
}: {
  id: string;
  flaeche: FlaecheText;
  nummer: number;
  /** Kategorie der Ausgangsposition: eine Fläche gibt es bei Miete und häuslichem Arbeitszimmer */
  kategorie: string;
  /** Netto und Steuer der Entnahme, wie `flaechenTeile` sie rechnet; null, solange die Fläche nicht gilt */
  entnahme: { net: Cents; tax: Cents } | null;
  /**
   * Wie die Position ihren Betrag nennt: brutto bei der Kleinbetragsrechnung, netto mit Steuerausweis, ohne Steuer (null)
   * einfach als Betrag
   */
  basis: "netto" | "brutto" | null;
  fehler?: string | undefined;
  entfernen: () => void;
  onAendern: (teil: Partial<FlaecheText>) => void;
}) {
  // Wie beim Betrag meldet die Zeile ihren Fehler erst nach dem Verlassen, nicht beim ersten Tastendruck
  const [verlassen, setVerlassen] = useState(false);
  const ausgefuellt = flaeche.business.trim() !== "" && flaeche.total.trim() !== "";
  const name = basis ? `Privat ${basis}` : "Privat";
  const betrag = entnahme && (basis === "brutto" ? entnahme.net + entnahme.tax : entnahme.net);
  return (
    <div className="dauerbeleg-flaeche">
      <div className="dauerbeleg-flaeche-rahmen">
        <FlaecheBlock
          id={id}
          flaeche={flaeche}
          nummer={nummer}
          fehler={fehler}
          fehlerBeimVerlassen={ausgefuellt ? flaecheZeileFehler(kategorie, flaeche) : null}
          verlassen={verlassen}
          onVerlassen={setVerlassen}
          onAendern={onAendern}
        />
        <button
          type="button"
          className="btn btn-ghost btn-icon flaeche-entfernen"
          aria-label={`Privatanteil nach Fläche Position ${nummer} entfernen`}
          onClick={(event) => {
            // Der Fokus geht an ⋯ der Position, dort kommt die Fläche wieder hinzu (docs/barrierefreiheit.md)
            const menue = event.currentTarget.closest(".position-row")?.querySelector<HTMLElement>(".line-actions button");
            entfernen();
            requestAnimationFrame(() => menue?.focus());
          }}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {/* Die Entnahme nur zum Lesen, in der Spalte des ersten Betrags wie am Beleg (DESIGN.md, Positionen) */}
      <Field label={name} className="flaeche-entnahme">
        {(control) => (
          <span className="feld-waehrung" data-waehrung="€">
            <input
              id={control.id}
              className="num"
              aria-label={`${name} Position ${nummer} in Euro`}
              value={betrag !== null ? formatDecimal(betrag) : ""}
              placeholder="–"
              readOnly
            />
          </span>
        )}
      </Field>
    </div>
  );
}
