import type { TaxTreatment } from "@haben/core";

/* Steuerkategorien der E-Rechnung und die Behandlungen in Haben, ohne Datenbank (auch für die Prüfung der Korrektur, #3108) */

/**
 * Welche Behandlungen zur Steuerkategorie einer Zeile passen (EN 16931, UNCL 5305): S und Z sind regulär, E steuerfrei
 * (§ 4 Nr. 8 ff. oder mit Vorsteuerabzug nach § 4 Nr. 2 bis 7, #2883) oder § 19 UStG. Eine Rechnung mit S und E zugleich passt so zu keiner Behandlung; regulär zu 0 % gebucht stünde der
 * steuerfreie Teil in keiner Kennzahl statt in Kz 48 (§ 4 Nr. 8 bis 29 UStG). Andere Kategorien (L, M, B) bildet Haben nicht ab.
 * Kategorie O gilt bei Auslandsleistungen, § 19 und nicht steuerbarem Schadensersatz; der Nutzer bestätigt die passende Behandlung.
 */
export const TREATMENTS_OF_CATEGORY: Record<string, readonly TaxTreatment[]> = {
  S: ["regulaer"],
  Z: ["regulaer"],
  E: ["steuerfrei", "steuerfrei_vorsteuer", "kleinunternehmer"],
  AE: ["reverse_charge", "bauleistung_13b"],
  K: ["ig_lieferung"],
  G: ["ausfuhr"],
  O: ["drittland", "eu_sonstige", "kleinunternehmer", "nicht_steuerbar"],
};
