import { type ReactNode, useState } from "react";
import { FormDialog } from "../../components/FormDialog.tsx";
import { Select } from "../../components/Select.tsx";
import { Field } from "../../components/Field.tsx";
import type { Kontokarte } from "../../lib/kontenkarten.ts";
import { abrufZugang } from "../../lib/kontenkarten-store.ts";
import { nachPruefung } from "../../lib/felder-pruefen.ts";
import { useNeuAusAdresse } from "../../lib/use-neu-aus-adresse.ts";
import type { Data } from "./-bank-daten.ts";

/*
 * „Datei importieren“ ohne gewähltes Konto (#3755): unter „Alle Konten“ und wenn das gezeigte Konto selbst abruft oder keine
 * Datei annimmt, fragt die Seite zuerst nach dem Konto.
 */

/** Ob das Menü der Karte „Datei importieren“ hat: ohne eigenen Abruf am Konto und mit Dateiimport (#3940) */
const nimmtDatei = (k: Kontokarte) => !abrufZugang(k.zugang) && !k.ohneDatei;

/** Konten, an denen die Bankseite eine Datei annimmt */
export const dateiKonten = (karten: readonly Kontokarte[]): Kontokarte[] => karten.filter(nimmtDatei);

function KontoWahlDialog({ konten, onWahl, onClose }: { konten: readonly Kontokarte[]; onWahl: (id: string) => void; onClose: () => void }) {
  const [id, setId] = useState(konten[0]!.id);
  return (
    <FormDialog open title="Datei importieren" onClose={onClose}>
      <form
        noValidate
        aria-label="Datei importieren"
        onSubmit={nachPruefung((event) => {
          event.preventDefault();
          onClose();
          // Noch im Klick: Nur dann öffnet der Browser die Dateiauswahl
          onWahl(id);
        })}
      >
        <Field label="Konto">
          {(control) => <Select {...control} value={id} onChange={setId} options={konten.map((k) => ({ value: k.id, label: k.name }))} />}
        </Field>
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary">
            Weiter
          </button>
        </div>
      </form>
    </FormDialog>
  );
}

/**
 * Dialog mit der Kontowahl und „Umsätze importieren“ aus der Schnellsuche: am gewählten Konto der Fokus auf seinen Import,
 * unter „Alle Konten“ oder bei einem Konto ohne „Datei importieren“ die Kontowahl. Nimmt kein Konto Dateien an, der Fokus
 * auf den ersten Knopf im Seitenkopf (#3940)
 */
export function useImportAusAdresse(
  data: Pick<Data, "karten" | "allAccounts">,
  karte: Kontokarte | null,
  dateiFuer: (id: string) => void,
): { oeffnen: (() => void) | null; dialog: ReactNode } {
  const [offen, setOffen] = useState(false);
  const konten = dateiKonten(data.karten.karten);
  const oeffnen = konten.length > 0 ? () => setOffen(true) : null;
  useNeuAusAdresse(() => {
    if (oeffnen && (data.allAccounts || (karte && !nimmtDatei(karte)))) oeffnen();
    else (document.getElementById("bank-datei-import") ?? document.querySelector<HTMLElement>(".konto-aktionen button"))?.focus();
  }, offen);
  return {
    oeffnen,
    dialog: offen && oeffnen ? <KontoWahlDialog konten={konten} onWahl={dateiFuer} onClose={() => setOffen(false)} /> : null,
  };
}
