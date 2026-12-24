import { z } from "zod";
import { describe, expect, it } from "vitest";
import { abrechnungSchema } from "./extraction-abrechnung.ts";
import { EXTRACTION_INSTRUCTIONS, extractionSchema } from "./extraction-schema.ts";

/*
 * Der Auftrag an die Auslesung für die Nummer eines Anschreibens (#3007, #3011). Ein Versorger druckt in einem
 * Anschreiben eine Referenz als Rechnungsnummer und daneben die Vertragsnummer. Nach der Entscheidung des Maintainers
 * (14.12.2026, #3007) entscheidet die Beschriftung: Steht die Nummer als Rechnungsnummer da, bleibt das Schreiben ein
 * Beleg mit dem Hinweis „Angekündigter Abschlag, keine abgerechnete Leistung“; nur eine Vertrags-, Kunden-, Zähler- oder
 * Geschäftsnummer gehört in die Liste vertragsnummer. Der frühere Zusatz „auch wenn das Schreiben sie selbst so
 * beschriftet“ ist gestrichen. Dieser Test hält die Anweisung fest, nicht die Antwort des Modells — die hängt am
 * eingerichteten Dienst.
 */
describe("Anweisung an die Auslesung: Nummer eines Anschreibens (#3007)", () => {
  it("eine als Rechnungsnummer beschriftete Nummer ist eine Rechnungsnummer, der frühere Zusatz ist gestrichen (#3011)", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain(
      "druckt ein Anschreiben eine Nummer nur als Referenz, obwohl es keine Leistung abrechnet und kein Rechnungsdatum trägt",
    );
    expect(EXTRACTION_INSTRUCTIONS).toContain("ist das keine Rechnungsnummer; das Datum eines Anschreibens ist kein Belegdatum");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Setze rechnungsnummer nur, wenn der Beleg sie als Rechnungsnummer druckt");
    expect(EXTRACTION_INSTRUCTIONS).not.toContain("auch wenn das Schreiben sie selbst so beschriftet");
  });

  it("die Vertrags-, Kunden-, Zähler- oder Geschäftsnummer gehört dann in vertragsnummer", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain("sonst null und die Nummer in die Liste vertragsnummer");
    // #3011: alle Nummern als Liste, jede wie gedruckt
    expect(EXTRACTION_INSTRUCTIONS).toContain(
      "trage dort alle Vertrags-, Kunden-, Zähler- und Geschäftsnummern ein, die das Dokument nennt, jede so, wie sie gedruckt steht",
    );
  });

  it("eine Abschlagsrechnung bleibt ein Beleg", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain("eine Abschlagsrechnung ist ebenso ein Beleg");
  });

  it("ein Abschlagsplan mit Entgelt und ausgewiesener Steuer bleibt ein Beleg, auch ohne Rechnungsnummer", () => {
    // § 14 Abs. 4 UStG mit § 31 Abs. 1 UStDV (Vorgabe des Maintainers, #3007/#3011): Ein Plan mit allen
    // Rechnungsangaben ist die Rechnung; der Anwendungserlass zu 14.1 Abs. 2 ist mit der E-Rechnung überholt
    expect(EXTRACTION_INSTRUCTIONS).toContain(
      "nennt ein Abschlagsplan dagegen ein Entgelt und die darauf entfallende Steuer, setze kuenftigeForderung auf false",
    );
    expect(EXTRACTION_INSTRUCTIONS).toContain("Er ist die Rechnung über die Abschläge (§ 14 Abs. 4 UStG mit § 31 Abs. 1 UStDV)");
  });

  it("ein Abschlagsplan mit Entgelt ohne ausgewiesene Steuer entscheidet nach der eigenen Rechnungsnummer", () => {
    // Der Fall fiel vorher in keinen der beiden Zweige (Befund zu #3011, Nebenbefund 3): weder „ohne Entgelt und ohne
    // ausgewiesene Steuer“ noch „mit Entgelt und Steuer“. Ohne eigene Nummer bleibt es die sichere Seite.
    expect(EXTRACTION_INSTRUCTIONS).toContain(
      "nennt er ein Entgelt, aber keine Steuer (etwa als Kleinunternehmer), entscheidet die eigene Rechnungsnummer: mit eigener Nummer false, ohne sie true",
    );
  });

  it("die Abschlagszahlung wird eigens abgefragt, weil der Hinweis am Beleg daran hängt (B3 zu #3011)", () => {
    // Der reale Fall meldet keine künftige Forderung: Der Abschlagsplan mit Entgelt und Steuer ist die Rechnung über die
    // Abschläge. Ohne eigene Beobachtung hätte der Hinweis „keine abgerechnete Leistung“ keine Grundlage in der Antwort.
    expect(EXTRACTION_INSTRUCTIONS).toContain(
      "Setze abschlagszahlung auf true, wenn das Dokument einen Abschlag oder eine Vorauszahlung auf eine noch nicht erbrachte Leistung nennt oder ankündigt",
    );
    expect(EXTRACTION_INSTRUCTIONS).toContain("abschlagszahlung trägt nur den Hinweis am Beleg und ändert die Einordnung nicht");
    // Die Ausnahme betrifft nur den Hinweis, nicht die Einordnung; „der Beleg“ statt des mehrdeutigen „Sie“ (#3767)
    expect(EXTRACTION_INSTRUCTIONS).toContain("ausgenommen ist nur der Hinweis: Bei einer Zeitraum-Abrechnung (abrechnung) trägt der Beleg den Hinweis nicht");
  });

  it("die Beschreibung von abrechnung verlangt sie bei jeder Zeitraum-Abrechnung, auch ohne Vorauszahlungen (#3767)", () => {
    // Die Feldbeschreibung sagte früher „mit Vorauszahlungen oder Abschlägen“; dann durfte die Auslesung bei einer
    // Jahresabrechnung ohne bisherige Vorauszahlungen `abrechnung` auf null lassen und die Ausnahme vom Hinweis griffe nicht.
    expect(abrechnungSchema.description).toContain("auch ohne Vorauszahlungen");
    // Ans Modell geht das JSON-Schema der Auslesung; die Beschreibung muss dort am Feld `abrechnung` stehen bleiben.
    const schema = z.toJSONSchema(extractionSchema) as { properties?: Record<string, { description?: string }> };
    expect(schema.properties?.abrechnung?.description).toContain("auch ohne Vorauszahlungen");
  });
});

describe("Anweisung an die Auslesung: Abschlagsplan mit gleich hohen Raten (#3386)", () => {
  it("trägt jede Rate als eigene Zeile ein und nennt die Jahressumme als Betrag", () => {
    // Ein Abschlagsplan mit zwölf gleichen Monatsraten kam als eine Position mit dem Monatsbetrag an (#3298);
    // die Jahressumme fehlte. Jede Rate ist eine eigene Zeile, die Summe steht in betraege und brutto.
    expect(EXTRACTION_INSTRUCTIONS).toContain("Steht auf dem Beleg ein Abschlagsplan mit gleich hohen Raten");
    expect(EXTRACTION_INSTRUCTIONS).toContain("trage jede Rate als eigene Zeile in positionen ein");
    expect(EXTRACTION_INSTRUCTIONS).toContain("die Zeilen ergeben zusammen die Jahressumme");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Nenne in betraege das Netto der Jahressumme und in brutto die Summe aller Raten, nicht die einzelne Rate");
  });
});

describe("Anweisung an die Auslesung: ausgewiesener Steuersatz (#2805)", () => {
  it("verlangt den gedruckten Satz statt einer festen Auswahl und keine steuerliche Einordnung", () => {
    expect(EXTRACTION_INSTRUCTIONS).not.toContain("19, 7 oder 0 %");
    expect(EXTRACTION_INSTRUCTIONS).toContain("ersetze ihn nie durch einen anderen Satz und beurteile nicht, ob er zulässig ist");
  });

  it("trennt „keine Umsatzsteuer“ (0) von einem fehlenden oder unleserlichen Satz (leerer Text)", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain("Weist der Beleg für einen Betrag keine Umsatzsteuer aus, ist steuersatz 0.");
    expect(EXTRACTION_INSTRUCTIONS).toContain("setze steuersatz auf einen leeren Text, nicht auf 0");
  });
});
