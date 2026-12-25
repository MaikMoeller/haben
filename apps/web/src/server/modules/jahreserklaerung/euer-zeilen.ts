import type { Cents } from "@haben/core";
import { EUER_AUSGABEN, EUER_EINNAHMEN, EUER_FIELDS, EUER_IAB_KORREKTUREN, euerFigurenFuerXml, type EuerFigures } from "@haben/elster";

/** Eine Zeile der Anlage EÜR für die Anzeige: Schlüssel, Feldkennung, amtlicher Text und Betrag */
export interface EuerZeile {
  key: keyof typeof EUER_FIELDS;
  kz: string;
  label: string;
  amount: Cents;
}

/** Was die Zeilen brauchen: das Jahr, die Figuren und der Betrag, der im Jahr mit dem Arbeitszimmer zusammenfällt */
export interface EuerZeilenQuelle {
  year: number;
  figures: EuerFigures;
  tagespauschaleAusschluss: { betrag: Cents };
}

/** Die vier Gruppen der Anlage EÜR, wie die Seite sie zeigt */
export interface EuerZeilenListe {
  einnahmen: EuerZeile[];
  ausgaben: EuerZeile[];
  korrekturen: EuerZeile[];
  /** Nach dem Gewinn: nachrichtlich die nicht abziehbaren Ausgaben, dann Entnahmen und Einlagen */
  privat: EuerZeile[];
}

/**
 * Die Zeilen der Anlage EÜR, die übermittelt werden. § 4 Abs. 5 Satz 1 Nr. 6c Satz 3 EStG nimmt die Tagespauschale aus
 * der Erklärung, soweit ein Abzug für das Arbeitszimmer vorgenommen wird; für 2023 hatte die Tagespauschale außerdem
 * noch kein eigenes Feld, sie steht dann mit dem Arbeitszimmer in E6003101. `buildEuerXml` und diese Anzeige lesen
 * deshalb beide `euerFigurenFuerXml` (#3151): Vorher las die Anzeige `figures` roh und führte die Feldkennung
 * E6006405, die das XML weder ab 2024 bei vollem Ausschluss noch je für 2023 hat.
 *
 * Felder ohne Betrag fallen weg, wie das Element im XML; die Reihenfolge kommt aus der übergebenen Liste.
 */
export function euerZeilen(quelle: EuerZeilenQuelle, keys: readonly (keyof typeof EUER_FIELDS)[]): EuerZeile[] {
  const figures = euerFigurenFuerXml(quelle.figures, quelle.tagespauschaleAusschluss.betrag, quelle.year);
  return keys.filter((key) => (figures[key] ?? 0) !== 0).map((key) => ({ key, ...EUER_FIELDS[key], amount: figures[key]! }));
}

/**
 * Die Zeilen der Anlage EÜR für die Seite. Entnahmen und Einlagen stehen immer da, auch mit 0,00 € — sie sind der
 * Übergang zum Privatkonto, keine Betriebsausgabe.
 */
export function euerZeilenFuerListe(quelle: EuerZeilenQuelle): EuerZeilenListe {
  const figures = euerFigurenFuerXml(quelle.figures, quelle.tagespauschaleAusschluss.betrag, quelle.year);
  return {
    einnahmen: euerZeilen(quelle, EUER_EINNAHMEN),
    ausgaben: euerZeilen(quelle, EUER_AUSGABEN),
    korrekturen: euerZeilen(quelle, EUER_IAB_KORREKTUREN),
    privat: [
      ...euerZeilen(quelle, [
        "kleinunternehmerAbzuege",
        "geschenkeNichtAbziehbar",
        "bewirtungNichtAbziehbar",
        "arbeitszimmerNichtAbziehbar",
        "gewerbesteuerNichtAbziehbar",
      ]),
      ...(["entnahmen", "einlagen"] as const).map((key) => ({ key, ...EUER_FIELDS[key], amount: figures[key] ?? 0 })),
    ],
  };
}
