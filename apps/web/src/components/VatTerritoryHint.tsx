import { vatTerritory, type VatTerritory } from "@haben/core";

/**
 * Prüfhinweis mit Herkunft, ohne die gewählte Behandlung zu ändern. Steht immer da, ohne
 * Sondergebiet leer: Als Live-Region sagt der Screenreader ihn nur an, wenn sie vor dem Text im DOM war, wie `announceHint`
 * in `Field` (#3156). Ein `div`, kein Absatz: Leer stünde der als leerer Absatz im Barrierefreiheitsbaum. Wer auf die id
 * verweist, tut das nur mit Sondergebiet.
 */
export function VatTerritoryHint({
  id,
  country,
  postalCode,
  confirmed,
}: {
  id: string;
  country?: string;
  postalCode?: string;
  confirmed?: VatTerritory | null;
}) {
  const territory = vatTerritory(country, postalCode, confirmed);
  const ausdrücklich = confirmed && vatTerritory(country, undefined, confirmed);
  return (
    <div id={id} className="field-hint" aria-live="polite" style={{ gridColumn: "1 / -1" }}>
      {territory && (
        <>
          {territory}: umsatzsteuerlich Drittland. Anschrift und gewählte Umsatzsteuer-Behandlung prüfen.{" "}
          {ausdrücklich ? "Ausdrücklich angegeben und bestätigt." : "Anhand der PLZ erkannt."}
        </>
      )}
    </div>
  );
}
