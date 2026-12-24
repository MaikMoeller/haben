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
  /** Restbuchwert der Abgänge des Jahres, den das Buchen mit ausbucht (#3545) */
  restbuchwert: number;
  /** Gemietete oder geleaste Fahrzeuge, deren Privatnutzung noch nicht gebucht ist (#3085) */
  fahrzeuge: string[];
  /** Etwas ist offen, ab dem 1. Dezember des Jahres, und kein früheres Jahr ist offen */
  buchbar: boolean;
}

/** Nichts zu buchen, für useAfaBuchen, wenn die Seite keinen Stand hat */
export const ohneAfa = (jahr: number): AfaBuchenStand => ({ jahr, anlagen: 0, summe: 0, restbuchwert: 0, fahrzeuge: [], buchbar: false });

/**
 * Warum an der fehlenden AfA Steuern hängen: Eine Rückstellung ist schon gebucht, Hebesatz und Verlustvorträge fehlen, auf
 * das Ergebnis fällt Steuer an, oder im Verlustjahr ist ein Verlustrücktrag angegeben (#3545)
 */
export type SteuerGrund = "rueckstellung" | "angaben" | "steuern" | "ruecktrag";

/** Fehlende AfA im Jahresabschluss (#3545) */
export interface AbschlussAfaStand extends AfaBuchenStand {
  steuern: SteuerGrund | null;
  /**
   * Der Abschluss kann sie mitbuchen: Das Jahr ist vorbei, und an ihr hängen keine Steuern (`steuern` ist null). Sonst wäre
   * die Steuerrückstellung nach dem Abschluss zu hoch und nicht mehr zu ändern
   */
  mitAbschluss: boolean;
}

/** Was in der Rückfrage zum Abschluss bestätigt wurde; closeYear bucht nur genau das */
export interface BestaetigteAfa {
  anlagen: number;
  summe: number;
  restbuchwert: number;
  fahrzeuge: number;
}

/** Was gebucht wird, als Wort für Knöpfe und Sätze */
export function afaWas({ anlagen, fahrzeuge }: { anlagen: number; fahrzeuge: number }): string {
  if (anlagen === 0) return "Privatnutzung";
  return fahrzeuge > 0 ? "AfA und Privatnutzung" : "AfA";
}

/** Name von Knopf und Rückfrage nach dem, was gebucht wird (DESIGN.md › Rückfragen), und die Zahlen dazu */
export function afaBuchenTexte(stand: AfaBuchenStand) {
  const was = afaWas({ anlagen: stand.anlagen, fahrzeuge: stand.fahrzeuge.length });
  const facts =
    stand.anlagen > 0
      ? [
          { label: "Anlagen", value: String(stand.anlagen) },
          { label: `AfA ${stand.jahr}`, value: formatEuro(stand.summe), strong: true },
          ...(stand.restbuchwert > 0 ? [{ label: "Restbuchwert der Abgänge", value: formatEuro(stand.restbuchwert), strong: true }] : []),
        ]
      : [];
  return { was, titel: `${was} ${stand.jahr} buchen`, facts };
}

/** Was vor dem Abschluss in welcher Reihenfolge zu buchen ist, wenn an der AfA Steuern hängen (#3545); `was` aus afaWas */
export function afaVorSteuern(was: string, grund: SteuerGrund): string {
  switch (grund) {
    case "rueckstellung":
      return `Für das Jahr ist schon eine Steuerrückstellung gebucht. Storniere sie, buche die ${was} und danach die Rückstellung neu: Mit dem Ergebnis ändern sich auch die Steuern.`;
    case "angaben":
      return `Speichere zuerst Hebesatz und Verlustvorträge: Fällt für das Jahr keine Steuer an, bucht der Abschluss die ${was} mit.`;
    case "steuern":
      return `Buche die ${was} zuerst und danach die Steuerrückstellungen: Mit dem Ergebnis ändern sich auch die Steuern.`;
    case "ruecktrag":
      return `Buche die ${was} zuerst und prüfe danach den Verlustrücktrag: Mit dem Verlust ändert sich auch, was sich zurücktragen lässt.`;
  }
}
