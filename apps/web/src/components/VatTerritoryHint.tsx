import { vatTerritory } from "@haben/core";

/**
 * Ruhiger Prüfhinweis; die PLZ ändert weder eine Behandlung noch die Festschreibungsprüfung. Steht immer da, ohne
 * Sondergebiet leer: Als Live-Region sagt der Screenreader ihn nur an, wenn sie vor dem Text im DOM war, wie `announceHint`
 * in `Field` (#3156). Ein `div`, kein Absatz: Leer stünde der als leerer Absatz im Barrierefreiheitsbaum. Wer auf die id
 * verweist, tut das nur mit Sondergebiet.
 */
export function VatTerritoryHint({ id, country, postalCode }: { id: string; country?: string; postalCode?: string }) {
  const territory = vatTerritory(country, postalCode);
  return (
    <div id={id} className="field-hint" aria-live="polite" style={{ gridColumn: "1 / -1" }}>
      {territory ? `${territory}: umsatzsteuerlich Drittland. Anschrift und gewählte Umsatzsteuer-Behandlung prüfen.` : null}
    </div>
  );
}
