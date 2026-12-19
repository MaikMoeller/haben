import { splitStrasse } from "../nachricht.ts";
import { escapeXml } from "../xml.ts";
import { ebilanzZeitraum } from "./taxonomie.ts";
import type { EbilanzInput } from "./xbrl.ts";

function gcdBausteine() {
  const d = 'contextRef="D-AKTJAHR"';
  const fact = (name: string, value?: string | null) =>
    value === undefined
      ? `<de-gcd:genInfo.${name} ${d}/>`
      : value === null
        ? `<de-gcd:genInfo.${name} ${d} xsi:nil="true"/>`
        : `<de-gcd:genInfo.${name} ${d}>${escapeXml(value)}</de-gcd:genInfo.${name}>`;
  const group = (name: string, inner: string[]) => [`<de-gcd:genInfo.${name}>`, ...inner, `</de-gcd:genInfo.${name}>`];
  return { fact, group };
}

/**
 * Stammdaten (GCD-Modul): Bericht, Zeitraum, Unternehmen; Aufbau wie in den Beispielen der ERiC-Dokumentation.
 * mitKontensalden: der Berichtsteil Kontensalden (KS) ist angekündigt und belegt.
 */
export function gcdFacts(input: EbilanzInput, mitKontensalden: boolean, mitAnlagenspiegel: boolean): string[] {
  const { fact, group } = gcdBausteine();
  const wj = ebilanzZeitraum(input);
  // KKE, SGE und SGEP sind für Kapitalgesellschaften rechtsformfremd; Taxonomie 6.9 verbietet sie auch leer, ERiC prüft
  // das ab 43.5 (Fehler 170185126, ERiC-Releasenotes 45.1, Kap. 7.1.16.1)
  const einzelunternehmen = input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek";
  const elements = ["B", "BAL", "BVV", "EB", "EV", "GuV", "KS", "STU", ...(einzelunternehmen ? ["SGE"] : [])];
  // Bilanz, Anlagenspiegel, GuV mit Betriebsvermögensvergleich, Kontennachweis
  const BERICHTSTEILE = new Set<string>([
    "B",
    "BVV",
    "GuV",
    ...(einzelunternehmen ? ["SGE"] : []),
    ...(mitAnlagenspiegel ? ["BAL"] : []),
    ...(mitKontensalden ? ["KS"] : []),
  ]);
  return [
    fact("doc.id.generationDate", input.erstellt),
    ...group("report.id.reportStatus", [fact("report.id.reportStatus.reportStatus.E")]),
    ...group("report.id.revisionStatus", [fact(`report.id.revisionStatus.revisionStatus.${input.berichtigt ? "B" : "E"}`)]),
    ...group(
      "report.id.reportElement",
      elements.map((e) => fact(`report.id.reportElement.reportElements.${e}`, BERICHTSTEILE.has(e) ? undefined : null)),
    ),
    // Nur 6.9 kennt die Begründung, warum der Kontennachweis fehlt (Technischer Leitfaden 6.9, Tz. B.12), als Mussfeld,
    // mit Kontennachweis leer; 6.10 hat sie gestrichen (Änderungsnachweis zur Taxonomie 6.10, Nr. 2)
    ...(input.taxonomie === "6.9" ? [fact("report.id.reportElement.reportElements.transmissionNotYetPossible", mitKontensalden ? null : "NoKS")] : []),
    ...group("report.id.statementType", [fact("report.id.statementType.statementType.E")]),
    fact("report.id.incomeStatementendswithBalProfit", "false"),
    ...group("report.id.accountingStandard", [fact("report.id.accountingStandard.accountingStandard.AO")]),
    // K: keine Sonderrechnungslegung (Kreditinstitute, Versicherungen, Krankenhäuser …)
    ...group("report.id.specialAccountingStandard", [fact("report.id.specialAccountingStandard.K")]),
    ...group("report.id.incomeStatementFormat", [fact("report.id.incomeStatementFormat.incomeStatementFormat.GKV")]),
    ...group("report.id.consolidationRange", [fact("report.id.consolidationRange.consolidationRange.EA")]),
    fact("report.period.fiscalYearBegin", wj.von),
    fact("report.period.fiscalYearEnd", wj.bis),
    fact("report.period.balSheetClosingDate", wj.bis),
    fact("report.period.fiscalPreviousYearBegin", wj.vorjahrVon),
    fact("report.period.fiscalPreviousYearEnd", wj.vorjahrBis),
    fact("report.period.balSheetClosingDatePreviousYear", wj.vorjahrBis),
    ...companyFacts(input),
  ];
}

/** Anschrift und Rechtsform gehören zum Unternehmen, die Berichtsteile zum Jahresbericht. */
function companyFacts(input: EbilanzInput): string[] {
  const { fact, group } = gcdBausteine();
  const einzelunternehmen = input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek";
  // Straße und Hausnummer getrennt, wie die Stammdaten sie verlangen; ohne Hausnummer bleibt die Angabe weg
  const anschrift = splitStrasse(input.firma.strasse);
  const street = anschrift?.strasse ?? input.firma.strasse.trim();
  const houseNo = anschrift ? `${anschrift.hausnummer}${anschrift.zusatz ?? ""}` : "";
  return [
    fact("company.id.business", null),
    ...group("company.id.domesticBranchOfForeignCompany", [fact("company.id.domesticBranchOfForeignCompany.other", null)]),
    ...group("company.id.entityWithTaxablePurposeBusiness", [fact("company.id.entityWithTaxablePurposeBusiness.normal", null)]),
    ...group("company.id.incomeClassification", [
      fact(`company.id.incomeClassification.${input.einkunftsart === "selbstaendig" ? "selfEmployment" : "trade"}`),
    ]),
    // Die UG (haftungsbeschränkt) ist eine GmbH (§ 5a GmbHG); die Taxonomie kennt keinen eigenen Schlüssel
    ...group("company.id.legalStatus", [fact(`company.id.legalStatus.legalStatus.${einzelunternehmen ? (input.rechtsform === "ek" ? "EU" : "EUN") : "GMBH"}`)]),
    fact("company.id.name", input.firma.name),
    fact("company.id.location", "Firmensitz"),
    fact("company.id.location.street", street),
    ...(houseNo ? [fact("company.id.location.houseNo", houseNo)] : []),
    fact("company.id.location.zipCode", input.firma.plz),
    fact("company.id.location.city", input.firma.ort),
    fact("company.id.location.country", "Deutschland"),
    ...group("company.id.idNo", [
      fact("company.id.idNo.type.companyId.ST13", input.steuernummer13),
      fact("company.id.idNo.type.companyId.STID", null),
      fact("company.id.idNo.type.companyId.STWID", null),
      // Kein Buchungsjahr: die ersten vier Ziffern der Steuernummer (Finanzamtsnummer)
      fact("company.id.idNo.type.companyId.BF4", input.steuernummer13.slice(0, 4)),
    ]),
    // Gesellschafter: Mussfeld der Stammdaten, bei Kapitalgesellschaften ohne Angaben (sie gelten Personengesellschaften).
    // Die neuen Prüfregeln der Taxonomie 6.10 zu Steuernummer, IdNr. und W-IdNr. der Gesellschafter und zu „noch nicht
    // vergeben“ [idNotAssigned] gelten nur für Personengesellschaften (Technischer Leitfaden 6.10, Tz. B.14.3.1.19 und
    // B.14.3.1.20; ERiC-Releasenotes 45.1, Kap. 3.1.8.1); idNotAssigned ist kein Mussfeld und bleibt weg.
    // Option nach § 1a KStG, Gesellschaftergruppe, laufende Nummer, Sonder- und Ergänzungsbilanz sowie die steuerliche
    // Bilanzart fehlen: rechtsformfremd für Kapitalgesellschaften, ab ERiC 43.5 auch leer abgelehnt (siehe oben)
    ...group("company.id.shareholder", [
      fact("company.id.shareholder.name", null),
      fact("company.id.shareholder.id", null),
      fact("company.id.shareholder.taxnumber", null),
      fact("company.id.shareholder.taxid", null),
      fact("company.id.shareholder.WID", null),
      ...group("company.id.shareholder.legalStatus", [fact("company.id.shareholder.legalStatus.legalStatus.NPP", null)]),
      ...group("company.id.shareholder.ShareDivideKey", [
        fact("company.id.shareholder.ShareDivideKey.numerator", null),
        fact("company.id.shareholder.ShareDivideKey.denominator", null),
      ]),
    ]),
    ...group("report.id.accordingTo", [
      fact("report.id.accordingTo.name", null),
      ...group("report.id.accordingTo.idNo", [fact("company.id.idNo.type.companyId.ST13", null), fact("company.id.idNo.type.companyId.BF4", null)]),
      fact("report.id.accordingTo.yearEnd", null),
    ]),
  ];
}
