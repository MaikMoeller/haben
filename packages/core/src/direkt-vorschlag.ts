import type { EigenesKonto, KategorieAngabe } from "./direkt-kategorie.ts";

/** Vorschlag für eine Buchung ohne Rechnung, etwa aus matching-direkt.ts und gruendung.ts */
export interface DirectSuggestion {
  kind:
    | "privat"
    | "spende"
    | "geldtransit"
    | "ustVorauszahlung"
    | "sondervorauszahlung"
    | "gebuehren"
    | "mahnerloes"
    | "mahngebuehrGezahlt"
    | "verzugszinsGezahlt"
    | "lohnsteuer"
    | "sozialversicherung"
    | "zinsertrag"
    | "kategorie"
    | "aufladung";
  reasons: string[];
  /** Einzahlung auf das Stammkapital (#4172): gebucht wie „privat“, in der Liste mit eigenem Text */
  stammeinlage?: true;
  /** Nur bei „kategorie“ und „aufladung“: Kategorie und Steuersatz, wie früher gebucht (#324, #1356) */
  kategorie?: KategorieAngabe;
  /** Eigenes Zins- oder Privatkonto der früheren Buchungen (#3593); das einer Kategorie steht in `kategorie` */
  ownAccount?: EigenesKonto;
  /** Alle KOST1, mit denen diese Art früher gebucht wurde; nur mit eingeschalteten Sphären (#3325) */
  kost1Ids?: readonly string[];
  /**
   * Nur mit Gegenbuchung vorschlagen: Gegenpartei „PayPal“ auf der Bank kann auch ein mit PayPal bezahlter Einkauf sein;
   * Geldtransit ist es erst, wenn im Konto des Dienstleisters die passende Auszahlung steht.
   */
  requiresCounterpart?: boolean;
  /** Ausgleich der Kreditkartenabrechnung: Die Gegenbuchung sucht `kartenausgleichGegenkonten` (#521) */
  kartenausgleich?: boolean;
  /** Bei Geldtransit: das eigene Konto auf der Gegenseite */
  counterAccountId?: string;
}
