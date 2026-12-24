import { formatEuro } from "@haben/core";
import type { RabattHinweis } from "../lib/serien-artikel.ts";

// Hinweis unter einer Position zu 0,00 € im Rechnungseditor und in der wiederkehrenden Rechnung (#2430)

/** Id des Hinweises unter einer Position zu 0,00 €; der Einzelpreis verweist per `hinweisId` darauf */
export const zeroHintId = (key: number) => `pos-null-${key}`;

/** Ziel von aria-describedby am Einzelpreis, solange die Vorlage einen Rabatt je Kunde nicht abzieht (#3826) */
export const discountHintId = (key: number) => `pos-rabatt-${key}`;

/** Hinweis unter einer Position der wiederkehrenden Rechnung: Sie hat kein Feld für den Rabatt je Kunde (`rabattNichtUebernommen`) */
export function DiscountHint({ lineKey, rabatt, einzelpreis }: { lineKey: number } & RabattHinweis) {
  return (
    <p id={discountHintId(lineKey)} className="line-note small muted">
      {`Für diesen Kunden gilt am Artikel ein Rabatt von ${rabatt}. Wiederkehrende Rechnungen ziehen ihn nicht ab: Soll er gelten, trag ${formatEuro(einzelpreis)} als Einzelpreis ein.`}
    </p>
  );
}

/** Hinweis unter einer Position zu 0,00 € (#2430, `nullPosition`), gestaltet wie die Hinweise unter einer Position */
export function ZeroHint({ lineKey }: { lineKey: number }) {
  return (
    <p id={zeroHintId(lineKey)} className="line-note small muted">
      Position zu 0,00 €: So steht sie auf dem Beleg. Fehlt der Preis, trag ihn ein.
    </p>
  );
}
