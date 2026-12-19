import { describe, expect, it } from "vitest";
import { creditNoteHint, detectCreditNote, type OwnCompany, type TextLine } from "./index.ts";

/*
 * Erhaltene Gutschrift (Gutschriftverfahren, § 14 Abs. 2 Satz 5 UStG): Der Kunde stellt die Rechnung aus, für uns ist sie
 * die Ausgangsrechnung. Vorlage ist die Provisionsgutschrift einer Plattform: eigener Name im Anschriftfeld, „Gutschrift“
 * im Titel, die eigene Steuernummer und USt-IdNr. als Angaben des Leistenden im Text, keine Fälligkeit, kein Rechnungsbezug.
 * Alle Namen, Kennungen und Beträge sind erfunden.
 */

const company: OwnCompany = {
  name: "Musterdesign Weber",
  ustId: "DE811907980",
  steuernummern: ["99/815/08150", "9981508150"],
  iban: "DE89370400440532013000",
  plz: "70173",
};

const line = (text: string, top: number, left = 0.1): TextLine => ({ page: 1, text, top, left });

const gutschriftLayout: TextLine[] = [
  line("Printshop Nord GmbH | Hafenweg 3 | DE-20457 Hamburg", 0.08),
  line("Musterdesign Weber", 0.16),
  line("Königstraße 1", 0.18),
  line("70173 Stuttgart", 0.2),
  line("Provisionsgutschrift Nr. PG-2026-0815", 0.26),
  line("Für die Vermittlung von Umsätzen der Printshop Nord GmbH im Zeitraum vom 08/2026 schreiben wir Dir folgenden Betrag gut:", 0.32),
  line("08/2026 UmsatzsteuerID: DE811907980, Steuernummer: 99/815/08150", 0.36),
  line("Designpreis 9,02 EUR 1,71 EUR 10,73 EUR", 0.44),
  line("Unsere USt-IdNr. (VAT-ID): DE 999 999 999", 0.6),
  line("IBAN: DE89370400440532013000", 0.7),
];

/** Eigene Ausgangsrechnung im üblichen Layout: kein Wort „Gutschrift“, der Kunde steht im Anschriftfeld */
const eigeneRechnung: TextLine[] = [
  line("Musterdesign Weber · Königstraße 1 · 70173 Stuttgart", 0.08),
  line("Kunde AG", 0.19),
  line("Hauptstraße 5", 0.21),
  line("10115 Berlin", 0.23),
  line("Rechnung RE-2026-042", 0.35),
  line("Gesamtbetrag 1.190,00 €", 0.6),
  line("USt-IdNr. DE 811 907 980 · St.-Nr. 99/815/08150", 0.9),
];

/** Gutschrift des Lieferanten an uns (Aufwandsminderung): unsere USt-IdNr. steht als Angabe des Empfängers */
const lieferantenGutschrift: TextLine[] = [
  line("Cloud Services Ireland Ltd · 1 Dock Road · Dublin", 0.08),
  line("Musterdesign Weber", 0.19),
  line("Königstraße 1", 0.21),
  line("70173 Stuttgart", 0.23),
  line("Gutschrift Nr. 2026-0815", 0.3),
  line("Ihre USt-IdNr.: DE811907980", 0.5, 0.55),
  line("Erstattung 100,00 EUR", 0.6),
];

describe("erhaltene Gutschrift erkennen", () => {
  it("erkennt die Provisionsgutschrift an Titel, eigener Steuernummer und Aussteller sicher", () => {
    const verdict = detectCreditNote({ lines: gutschriftLayout, gross: 1073, issuerIsContact: true }, company);
    expect(verdict.level).toBe("sicher");
    expect(verdict.signals.map((s) => s.rule)).toEqual(expect.arrayContaining(["gutschrift-im-titel", "steuernummer-im-text", "aussteller-ist-kontakt"]));
  });

  it("erkennt eine E-Rechnung vom Typ 389 ohne Textebene", () => {
    const verdict = detectCreditNote({ typeCode: "389", gross: 1073 }, company);
    expect(verdict.level).toBe("sicher");
    expect(verdict.signals[0]?.rule).toBe("gutschrift-typ");
  });

  it("hält eine eigene Rechnung ohne das Wort „Gutschrift“ nicht für eine Gutschrift", () => {
    expect(detectCreditNote({ lines: eigeneRechnung, gross: 119_000 }, company).level).toBe("keine");
  });

  it("hält eine Gutschrift des Lieferanten an uns nicht für unsere Ausgangsrechnung", () => {
    const verdict = detectCreditNote({ lines: lieferantenGutschrift, gross: 10_000, issuerIsContact: true }, company);
    expect(verdict.level).toBe("keine");
  });

  it("erkennt ein Storno (381 mit Rechnungsbezug) nicht als Gutschrift", () => {
    const verdict = detectCreditNote({ lines: gutschriftLayout, typeCode: "381", isCreditNote: true, correctsInvoice: true, gross: 1073 }, company);
    expect(verdict.level).toBe("keine");
    expect(verdict.signals.map((s) => s.rule)).toEqual(expect.arrayContaining(["storno", "bezug-auf-rechnung"]));
  });

  it("hält eine Gutschrift des Lieferanten ohne eigene Kennung nicht für unsere Ausgangsrechnung", () => {
    const lines = [
      line("Cloud Services Ireland Ltd · 1 Dock Road · Dublin", 0.08),
      line("Musterdesign Weber", 0.19),
      line("Königstraße 1", 0.21),
      line("70173 Stuttgart", 0.23),
      line("Gutschrift Nr. 2026-0815", 0.3),
      line("Erstattung 100,00 EUR", 0.6),
    ];
    expect(detectCreditNote({ lines, gross: 10_000, issuerIsContact: true }, company).level).toBe("keine");
  });

  it("hält unsere eigene Gutschrift an einen Kunden nicht für eine erhaltene", () => {
    const lines = [
      line("Musterdesign Weber · Königstraße 1 · 70173 Stuttgart", 0.08),
      line("Kunde AG", 0.19),
      line("Hauptstraße 5", 0.21),
      line("10115 Berlin", 0.23),
      line("Gutschrift Nr. G-2026-001", 0.3),
      line("Gestaltung Flyer -595,00 EUR", 0.5),
      line("USt-IdNr. DE 811 907 980 · St.-Nr. 99/815/08150", 0.9),
    ];
    expect(detectCreditNote({ lines, gross: 59_500 }, company).level).toBe("keine");
  });

  it("erkennt einen Typ 389 auch mit Rechnungsbezug als Gutschrift", () => {
    expect(detectCreditNote({ typeCode: "389", correctsInvoice: true, gross: 1073 }, company).level).toBe("sicher");
  });

  it("wertet einen negativen Betrag als Gutschrift an uns", () => {
    expect(detectCreditNote({ lines: gutschriftLayout, gross: -1073, issuerIsContact: true }, company).level).toBe("keine");
  });

  it("nennt im Hinweis, dass es keine Ausgabe ist", () => {
    const hint = creditNoteHint(detectCreditNote({ lines: gutschriftLayout, gross: 1073, issuerIsContact: true }, company));
    expect(hint).toContain("Gutschrift deines Kunden");
    expect(hint).toContain("keine Ausgabe");
    expect(creditNoteHint(detectCreditNote({ lines: eigeneRechnung }, company))).toBeNull();
  });
});
