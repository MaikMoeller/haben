import { useServerFn } from "@tanstack/react-start";
import { SoWirdGebuchtAbschnitt, type VorschauErgebnis } from "../../../components/Buchungsvorschau.tsx";
import { formatDate } from "../../../lib/format.ts";
import { previewDocumentBooking } from "../../../server/functions/documents.ts";
import { documentInput, saetzeOhnePosition } from "./-beleg-pruefung.ts";
import { ohnePositionFehler } from "./-beleg-satz-vom-beleg.ts";
import { RUNDUNG_MINDESTNUTZUNG } from "./-beleg-vorsteuer.ts";
import type { Detail } from "./-beleg-vorschau.tsx";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/*
 * „So wird gebucht“ (#1975): unter den Positionen, zugeklappt wie „Zum Überweisen“ (Abschnitt: Buchungsvorschau.tsx). Die
 * Buchungen rechnet buchungsvorschau.ts, mit denen Haben den Beleg buchen würde. Lässt sich so nicht buchen, steht der
 * Grund da, auch der, den nur das Formular kennt (ein Satz ohne Position oder ein beim Runden verlorener Privatanteil
 * über 90 %).
 */

const TITEL = { beleg: "Beleg", zahlung: "Zahlung" } as const;

/** Ob der Abschnitt offen ist; die Seite hält es, damit er das Neuaufsetzen des Formulars nach dem Speichern übersteht */
export interface Aufgeklappt {
  offen: boolean;
  setOffen: (offen: boolean) => void;
}

export function SoWirdGebucht({ f, data, aufgeklappt }: { f: DocumentFormState; data: Detail; aufgeklappt: Aufgeklappt }) {
  const vorschau = useServerFn(previewDocumentBooking);
  const id = data.document.id;
  // Der Server bekommt nur Positionen und gerundete Beträge. Diese beiden Gründe kennt nur das Formular.
  const formularFehler = f.rundungsfehler?.size
    ? RUNDUNG_MINDESTNUTZUNG
    : saetzeOhnePosition(f, Boolean(f.reverseCharge))
        .map((satz) => ohnePositionFehler(satz, f.steuerLautBeleg[satz]))
        .find((fehler) => fehler !== null);

  async function rechne(eingabe: string): Promise<VorschauErgebnis> {
    const ergebnis = await vorschau({ data: { id, document: JSON.parse(eingabe) } });
    if ("problem" in ergebnis) return ergebnis;
    const mitTitel = ergebnis.buchungen.length > 1;
    return {
      ...ergebnis,
      buchungen: ergebnis.buchungen.map((b) => ({
        schluessel: b.art,
        titel: mitTitel ? `${TITEL[b.art]} am ${formatDate(b.datum)}` : null,
        zeilen: b.zeilen,
      })),
    };
  }

  return (
    <SoWirdGebuchtAbschnitt
      offen={aufgeklappt.offen}
      onOffen={aufgeklappt.setOffen}
      ebene={2}
      eingabe={JSON.stringify(documentInput(f, f, f))}
      rechne={rechne}
      vorab={formularFehler ?? undefined}
      ausfall="Die Vorschau lässt sich gerade nicht rechnen. Speichern und Buchen gehen trotzdem."
    />
  );
}
