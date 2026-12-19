import { inEuVatArea, type TaxTreatment } from "./treatment.ts";
import type { OutgoingTaxDetails } from "./outgoing-tax.ts";
import { vatTerritory } from "./vat-territories.ts";

/**
 * Gemeinsame Firmen-/Belegregel für Rechnung, Angebot, Serie und API; die sachlichen Voraussetzungen
 * der gewählten Befreiung beurteilt der Unternehmer. § 19 Abs. 1 Satz 2 und § 3a UStG:
 * https://www.gesetze-im-internet.de/ustg_1980/__19.html
 * https://www.gesetze-im-internet.de/ustg_1980/__3a.html
 * Das Umsatzsteuergebiet schließt Monaco ein (§ 1 Abs. 2a UStG), auch beim ausdrücklich erfassten Leistungsort:
 * https://www.gesetze-im-internet.de/ustg_1980/__1.html
 *
 * `kleinunternehmer` ist der Stand heute. `kleinunternehmerAmLeistungstag` geben nur Rechnungen an, die eine Leistung
 * abrechnen (`kleinunternehmerFuerLeistungstag`), BMF-Schreiben vom 18.03.2025:
 *
 * - Umsätze, die vor dem Übergang zur Regelbesteuerung ausgeführt wurden, fallen weiter unter § 19 Abs. 1 UStG, auch
 *   wenn die Rechnung danach kommt (Abschn. 19.7 Abs. 1 Satz 1 UStAE, #2014). Dann bleibt auch die Regelbesteuerung
 *   wählbar: Wird die Grenze im laufenden Jahr überschritten, gilt sie schon für den Umsatz, der sie überschreitet
 *   (Abschn. 19.7 Abs. 1 Satz 2 und 3 UStAE).
 * - Umsätze, die vor dem Übergang zu § 19 ausgeführt wurden, unterliegen der Regelbesteuerung (Abschn. 19.7 Abs. 5
 *   Satz 1 UStAE, #2938): Für sie gelten die Regeln ohne Kleinunternehmer, § 19 ist gesperrt. Eine Ausnahme wie die
 *   Grenze in Abs. 1 kennt diese Richtung nicht.
 * https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Umsatzsteuer/Umsatzsteuer-Anwendungserlass/2025-03-18-sonderregelung-kleinunternehmer.pdf
 */
export function outgoingTaxIssues(
  treatment: TaxTreatment,
  details: OutgoingTaxDetails | null | undefined,
  kleinunternehmer: boolean,
  /** Ländercode des Inlands (`land.inland`) */
  inland: string,
  kleinunternehmerAmLeistungstag?: boolean,
): string[] {
  if (treatment === "nicht_steuerbar") {
    return details?.assetDisposal
      ? [
          "Nicht steuerbarer Schadensersatz oder Mahnkosten können nicht zugleich als Anlagenverkauf erfasst werden; setze „Verkauf aus dem Anlagevermögen“ auf „Nein“",
        ]
      : [];
  }
  const issues: string[] = [];
  // Der Vorsteuerabzug bleibt nur bei § 4 Nr. 2 bis 7 (§ 15 Abs. 3 Nr. 1 Buchst. a UStG); ohne Zuordnung gilt der Hinweis
  const vorschrift = treatment === "steuerfrei_vorsteuer" ? details?.exemption : null;
  if (vorschrift && !/^[2-7][a-z]?$/.test(vorschrift.number)) {
    issues.push("Steuerfrei mit Vorsteuerabzug gilt nur für § 4 Nr. 2 bis 7 UStG; für andere Befreiungen bitte „Steuerfreie Leistung“ wählen");
  }
  const place = details?.foreignPlace;
  // Nur der ausdrücklich erfasste tatsächliche Ort zählt hier, niemals die Anschrift des Kunden.
  const territory = vatTerritory(place?.country, place?.postalCode, place?.vatTerritory);
  const euForeignPlace = place && place.country !== inland && inEuVatArea(place.country) && !territory;
  const foreignConfirmed = Boolean(
    place && /^[A-Z]{2}$/.test(place.country) && (place.country !== inland || (treatment === "drittland" && territory)) && place.noForeignVat,
  );
  if (place && ((treatment === "reverse_charge" && !euForeignPlace) || (treatment === "drittland" && inEuVatArea(place.country) && !territory))) {
    issues.push("Der tatsächliche Leistungsort passt nicht zur gewählten EU-/Drittland-Behandlung");
  }
  if (treatment === "eu_sonstige" && (!foreignConfirmed || !euForeignPlace)) {
    issues.push(
      "Für die sonstige EU-Leistung bitte den tatsächlichen Leistungsort im EU-Ausland und die Behandlung ohne auszuweisende ausländische Umsatzsteuer bestätigen",
    );
  }
  if (kleinunternehmerRegelnGelten(kleinunternehmer, kleinunternehmerAmLeistungstag)) {
    const exemption = details?.exemption;
    const allowedExemption = (exemption?.number === "14" && exemption.letter === "a") || (exemption?.number === "21" && !exemption.letter);
    if (treatment === "steuerfrei" && !allowedExemption) {
      issues.push("Als Kleinunternehmer bitte die eigene Vorschrift § 4 Nr. 14 Buchst. a oder Nr. 21 strukturiert zuordnen; alter Freitext bleibt ungeklärt");
    } else if ((treatment === "reverse_charge" || treatment === "drittland") && !foreignConfirmed) {
      issues.push(
        "Als Kleinunternehmer bitte den tatsächlichen ausländischen Leistungsort und die Behandlung ohne auszuweisende ausländische Umsatzsteuer bestätigen",
      );
    } else if (treatment === "bauleistung_13b") {
      // § 13b erfasst nur steuerpflichtige Umsätze; die eines Kleinunternehmers sind steuerfrei (§ 19 Abs. 1 UStG, #1934)
      issues.push("Als Kleinunternehmer gibt es keine Bauleistung nach § 13b: deine Umsätze sind steuerfrei (§ 19 Abs. 1 UStG); bitte § 19 wählen");
    } else if (treatment === "regulaer" || treatment === "ig_lieferung" || treatment === "ausfuhr" || treatment === "steuerfrei_vorsteuer") {
      issues.push("Als Kleinunternehmer bitte § 19, eine unterstützte eigene Befreiung oder einen geklärten ausländischen Leistungsort wählen");
    }
  } else if (treatment === "drittland" && territory && !foreignConfirmed) {
    issues.push("Für den tatsächlichen Leistungsort im Sondergebiet bitte die Behandlung ohne auszuweisende ausländische Umsatzsteuer bestätigen");
  } else if (treatment === "kleinunternehmer" && !kleinunternehmerAmLeistungstag) {
    issues.push(
      kleinunternehmer
        ? "Die Leistung stammt aus einem Jahr vor deinem Wechsel zum Kleinunternehmer und unterliegt der Regelbesteuerung; bitte eine andere Behandlung wählen"
        : kleinunternehmerAmLeistungstag === undefined
          ? "Die Kleinunternehmerregelung ist in den Einstellungen nicht eingeschaltet; bitte eine andere Behandlung wählen"
          : "Die Kleinunternehmerregelung ist nicht eingeschaltet und gilt nur für Leistungen aus einem Jahr vor Beginn der Regelbesteuerung; bitte eine andere Behandlung wählen",
    );
  }
  return issues;
}

/**
 * Gelten für die Rechnung die Regeln des Kleinunternehmers? Heute Kleinunternehmer und die Leistung nicht aus einem Jahr
 * davor (#2938); ohne Leistungstag nach dem Stand heute. Für Prüfung, Auswahl und Hinweise im Editor dieselbe Regel.
 */
export function kleinunternehmerRegelnGelten(kleinunternehmer: boolean, kleinunternehmerAmLeistungstag?: boolean): boolean {
  return kleinunternehmer && kleinunternehmerAmLeistungstag !== false;
}
