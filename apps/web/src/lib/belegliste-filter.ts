/* Filter- und Sortierwerte der Belegliste ohne Importe, damit die Route sie in validateSearch ohne Tabellen- und Kontenplan-Code lädt. */

/**
 * Filter der Belegliste in der Adresse. Ohne Angabe wählt die Seite „Zu prüfen“, solange Belege warten, sonst „Alle“
 * (#2872); „Alle“ steht deshalb ausdrücklich als `alle` in der Adresse. „Gebucht“ zählt auch stornierte Belege, die im Code „gebucht“
 * bleiben. „Kein Beleg“ sind die ungebuchten, die laut KI gar kein Beleg sind (#2353); sie zählen auch zu „Zu prüfen“.
 * „In Vorlage“ und „Abgelegt“ sind die Vorlagegrundlagen (#3298): abgeleitet bzw. gespeichert, beide ungebucht.
 * „Abzurechnen“ sind gebuchte Belege mit angelegten, noch nicht abgerechneten Weiterberechnungen (#1519).
 * „Offen im Zeitraum“ ist der Filter aus dem BWA-Hinweis (#3400): ungebucht, Datum im Zeitraum oder ohne Datum.
 */
export type BelegFilter = "alle" | "pruefen" | "kein-beleg" | "gebucht" | "in-vorlage" | "abgelegt" | "weiterberechnung-offen" | "unvollstaendig";
export const BELEG_FILTER = [
  "alle",
  "pruefen",
  "kein-beleg",
  "gebucht",
  "in-vorlage",
  "abgelegt",
  "weiterberechnung-offen",
  "unvollstaendig",
] as const satisfies readonly BelegFilter[];

/** Spaltenköpfe, nach denen die Liste sortiert (#1112) */
export const BELEG_SPALTEN = ["datum", "lieferant", "kategorie", "brutto", "status"] as const;
export type BelegSpalte = (typeof BELEG_SPALTEN)[number];
export const RICHTUNGEN = ["auf", "ab"] as const;
