import { formatEuro } from "@haben/core";

/** Was das Buchen des Jahres unter Anlagen noch bucht, als Text: „eine Anlage“, „2 Anlagen und ein Fahrzeug“, „ein Fahrzeug“ (#3085) */
export function offeneAfaText({ anlagen, fahrzeuge }: { anlagen: number; fahrzeuge: number }): string {
  return [anlagen > 0 && (anlagen === 1 ? "eine Anlage" : `${anlagen} Anlagen`), fahrzeuge > 0 && (fahrzeuge === 1 ? "ein Fahrzeug" : `${fahrzeuge} Fahrzeuge`)]
    .filter(Boolean)
    .join(" und ");
}

/** Was „AfA … buchen“ im Jahr bucht und ob es jetzt geht, für die Rückfrage auf Anlagen und Jahreserklärung (#2884) */
export interface AfaBuchenStand {
  jahr: number;
  /** Anlagen, deren AfA bzw. Privatnutzung des Jahres noch nicht gebucht ist */
  anlagen: number;
  /** Summe ihrer AfA im Jahr, Sonder-AfA eingeschlossen */
  summe: number;
  /** Gemietete oder geleaste Fahrzeuge, deren Privatnutzung noch nicht gebucht ist (#3085) */
  fahrzeuge: string[];
  /** Etwas ist offen, ab dem 1. Dezember des Jahres, und kein früheres Jahr ist offen */
  buchbar: boolean;
}

/** Name von Knopf und Rückfrage nach dem, was gebucht wird (DESIGN.md › Rückfragen), und die Zahlen dazu */
export function afaBuchenTexte(stand: AfaBuchenStand) {
  const was = stand.anlagen > 0 ? (stand.fahrzeuge.length > 0 ? "AfA und Privatnutzung" : "AfA") : "Privatnutzung";
  const facts =
    stand.anlagen > 0
      ? [
          { label: "Anlagen", value: String(stand.anlagen) },
          { label: `AfA ${stand.jahr}`, value: formatEuro(stand.summe), strong: true },
        ]
      : [];
  return { was, titel: `${was} ${stand.jahr} buchen`, facts };
}
