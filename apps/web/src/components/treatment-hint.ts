import { kleinunternehmerRegelnGelten, type TaxTreatment } from "@haben/core";

const KU_HINT = "Die Kleinunternehmerregelung lässt eine eigene Befreiung oder einen geklärten ausländischen Leistungsort zu.";

/** Abschn. 19.7 Abs. 1 Satz 1 UStAE: Es zählt, wann die Leistung ausgeführt wurde, nicht das Datum der Rechnung (#2014) */
export const KU_NACH_WECHSEL_HINT =
  "Die Leistung fällt in deine Zeit als Kleinunternehmer: Die Rechnung bleibt nach § 19 UStG ohne Umsatzsteuer, auch nach dem Wechsel zur Regelbesteuerung (Abschn. 19.7 Abs. 1 UStAE). Es zählt der Leistungstag, nicht das Rechnungsdatum.";

/** Abschn. 19.7 Abs. 5 Satz 1 UStAE: Eine Leistung aus der Zeit vor dem Wechsel zu § 19 bleibt regelbesteuert (#2938) */
export const REGEL_VOR_WECHSEL_HINT =
  "Die Leistung stammt aus einem Jahr vor deinem Wechsel zum Kleinunternehmer: Sie unterliegt der Regelbesteuerung, auch wenn die Rechnung danach kommt (Abschn. 19.7 Abs. 5 UStAE). Es zählt der Leistungstag, nicht das Rechnungsdatum.";

/** § 12 UStG: Sätze einer regelbesteuerten Rechnung, 0 % nur nach Abs. 3 in Kz 87 (#3407) */
const REGULAER_HINT =
  "19 % oder 7 % nach § 12 Abs. 1 und 2 UStG. 0 % nur für Photovoltaikanlagen samt Speicher und Installation an den Betreiber, auf oder nahe einer Wohnung oder einem Gebäude für das Gemeinwohl; bis 30 kW (peak) im Marktstammdatenregister gilt das als erfüllt (§ 12 Abs. 3 UStG). Haben meldet sie in Kz 87.";

/** Hinweis mit Vorschrift und Kennzahl unter der Auswahl der Behandlung; auch die Übernahme einer Fremdrechnung zeigt ihn */
export function treatmentHint(treatment: TaxTreatment, kleinunternehmer: boolean, amLeistungstag?: boolean): string | undefined {
  const kuRegelnGelten = kleinunternehmerRegelnGelten(kleinunternehmer, amLeistungstag);
  const vorWechsel = kleinunternehmer && !kuRegelnGelten;
  switch (treatment) {
    case "kleinunternehmer":
      if (kuRegelnGelten) {
        return "Kleinunternehmerregelung nach § 19 UStG, in den Einstellungen eingetragen. Eigene Befreiungen und geklärte Auslandsleistungen wählst du je Beleg.";
      }
      if (vorWechsel) return "Kleinunternehmerregelung nach § 19 UStG, in den Einstellungen eingetragen; sie gilt ab dem Jahr deines Wechsels.";
      return amLeistungstag
        ? KU_NACH_WECHSEL_HINT
        : "Kleinunternehmerregelung nach § 19 UStG; gilt nur, wenn sie in den Einstellungen eingeschaltet ist, oder für eine Leistung aus einem Jahr vor Beginn der Regelbesteuerung.";
    case "reverse_charge":
      return "Nur für Dienstleistungen und Nutzungsrechte (sonstige Leistungen, § 3 Abs. 9 UStG) an Unternehmen im EU-Ausland mit USt\u2011IdNr.; der Leistungsort liegt beim Kunden (§ 3a Abs. 2 UStG). Zusätzlich in der Zusammenfassenden Meldung angeben. Nicht für Privatkunden.";
    case "bauleistung_13b":
      return "Bauleistung (§ 13b Abs. 2 Nr. 4 UStG) an einen Unternehmer, der selbst nachhaltig Bauleistungen erbringt; Nachweis ist die Bescheinigung USt 1 TG seines Finanzamts (§ 13b Abs. 5 Satz 2 UStG). Der Kunde schuldet die Steuer, die Rechnung zeigt keine Umsatzsteuer und den Hinweis „Steuerschuldnerschaft des Leistungsempfängers“ (§ 14a Abs. 5 UStG). Haben meldet Kz 60. Nicht als Kleinunternehmer.";
    case "drittland":
      return "Dienstleistung oder Nutzungsrecht (sonstige Leistung, § 3 Abs. 9 UStG) mit Leistungsort im Nicht-EU-Ausland (§ 3a UStG): in Deutschland nicht steuerbar, Kz 45.";
    case "nicht_steuerbar":
      return "Kein Leistungsaustausch, etwa echter Schadensersatz oder nachgewiesene Mahnkosten. Belege nach Abschn. 1.3 Abs. 1 und 6 UStAE.";
    case "eu_sonstige":
      return "Ohne Reverse Charge: für geklärte Dienstleistungen und Nutzungsrechte mit Leistungsort im EU-Ausland (§ 3a UStG), auch an Privatkunden, ohne auszuweisende ausländische Umsatzsteuer. In Deutschland nicht steuerbar. Kein B2B-Reverse-Charge.";
    case "ig_lieferung":
      return "Steuerfreie innergemeinschaftliche Lieferung (§ 4 Nr. 1 Buchst. b, § 6a UStG): nur für Ware an einen Kunden mit USt\u2011IdNr. in einem anderen EU-Land. Den Gelangensnachweis (§ 17a UStDV) zur Rechnung aufbewahren; Haben meldet Kz 41 und die Zusammenfassende Meldung.";
    case "ausfuhr":
      return "Steuerfreie Ausfuhrlieferung (§ 4 Nr. 1 Buchst. a, § 6 UStG): nur für Ware, die ins Drittland gelangt, mit Ausfuhrnachweis (§§ 8–11 UStDV). Dienstleistungen ins Drittland sind „Nicht-EU-Ausland: Dienstleistung, ohne deutsche Umsatzsteuer“.";
    case "steuerfrei_vorsteuer":
      return "Steuerfreie Umsätze nach § 4 Nr. 2 bis 7 UStG, etwa Lieferungen zur Ausrüstung oder Versorgung von Flugzeugen einer Fluggesellschaft, die überwiegend international fliegt (§ 8 Abs. 2 UStG). Der Vorsteuerabzug bleibt (§ 15 Abs. 3 Nr. 1 Buchst. a UStG); Haben meldet Kz 43. Den Nachweis (§ 18 UStDV) zur Rechnung aufbewahren. Nicht als Kleinunternehmer.";
    case "regulaer":
      if (kuRegelnGelten) return KU_HINT;
      return vorWechsel ? `${REGEL_VOR_WECHSEL_HINT} ${REGULAER_HINT}` : REGULAER_HINT;
    case "steuerfrei":
      return `Steuerbefreiung nach § 4 UStG; die Vorschrift gibst du darunter an.${kuRegelnGelten ? ` ${KU_HINT}` : ""}`;
    default:
      return kuRegelnGelten ? KU_HINT : vorWechsel ? REGEL_VOR_WECHSEL_HINT : undefined;
  }
}
