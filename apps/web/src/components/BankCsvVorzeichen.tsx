import type { BankCsvMapping } from "@haben/import/bank-zuordnung";
import { vorzeichenZaehlt } from "./bank-csv-zuordnung-start.ts";
import { NewTabLink } from "./NewTabLink.tsx";

const FALSCH_IMPORTIERT = "https://haben.app/bank-spaltenzuordnung.html#mit-falschem-vorzeichen-importiert";

/**
 * „Vorzeichen umkehren“ und die Hinweise dazu (#521). Den Haken gibt es nur, solange das Vorzeichen am Betrag die Richtung
 * angibt. Die Live-Region darunter steht immer da und sagt an, was eine Änderung an einem anderen Feld bewirkt: Der
 * gesetzte Haken entfällt, oder Richtung und Vorzeichen weichen von der Zuordnung am Konto ab.
 */
export function VorzeichenFeld({
  mapping,
  geaendert,
  entfallen,
  onInvertSign,
}: {
  mapping: BankCsvMapping;
  /** Richtung oder Vorzeichen sind anders als in der gespeicherten Zuordnung für diese Kopfzeile */
  geaendert: boolean;
  /** Der Haken war gesetzt und entfällt durch eine zugeordnete Spalte */
  entfallen: boolean;
  onInvertSign: (invertSign: boolean) => void;
}) {
  return (
    <>
      {vorzeichenZaehlt(mapping) && (
        <div className="checkbox-hinted">
          <label className="checkbox">
            <input
              type="checkbox"
              checked={mapping.invertSign ?? false}
              onChange={(e) => onInvertSign(e.target.checked)}
              aria-describedby="csv-zuordnung-vorzeichen-hint"
            />
            Vorzeichen umkehren
          </label>
          <span id="csv-zuordnung-vorzeichen-hint" className="field-hint">
            Wenn Ausgänge in der Datei ohne Minus stehen und Eingänge mit, wie bei manchen Kreditkarten.
          </span>
        </div>
      )}
      <div className="field-hint stack" aria-live="polite">
        {entfallen && <span>„Vorzeichen umkehren“ entfällt: Die neue Spalte sagt schon, was ein Ausgang ist.</span>}
        {geaendert && (
          <div className="banner">
            {/* relative hält den unsichtbaren Zusatz des Links im Dialog, sonst rollt er am schmalen Handy seitlich */}
            <span style={{ position: "relative" }}>
              Richtung oder Vorzeichen sind anders als beim letzten Import in dieses Konto. Prüfe die Vorschau: Ausgänge brauchen ein Minus. Fehlt es, stell die
              Einstellung wieder zurück. Schon importierte Umsätze ändert Haben nicht: Enthält die Datei sie noch einmal, stehen sie danach doppelt da, als
              Eingang und als Ausgang. <NewTabLink href={FALSCH_IMPORTIERT}>Mit falschem Vorzeichen importiert?</NewTabLink>
            </span>
          </div>
        )}
      </div>
    </>
  );
}
