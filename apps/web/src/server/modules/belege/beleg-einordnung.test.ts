import { describe, expect, it } from "vitest";
import { belegEinordnung } from "./beleg-einordnung.ts";

/*
 * Beleg oder nicht (#3007, #3011): Die Vertragsbestätigung eines Versorgers kündigt den ersten Abschlag an und rechnet
 * nichts ab; der Mietvertrag ohne Beträge ist die Gegenprobe, die grün bleiben muss. Die Nummer im Kopf des Schreibens
 * kann eine Vertrags-, Kunden- oder Zählernummer sein; die Antwort des Modells führt sie in einer Liste, und verglichen
 * wird die ganze Nummer, nicht ihr Anfang. Geprüft wird die Entscheidung selbst, die Antwort des Modells ist gestellt.
 */

/*
 * Erfundenes Paar in der gemessenen Form aus der Abnahme (#3007, #3011): neunstellige Vertragsnummer, die gedruckte
 * Nummer ist zwanzigstellig und beginnt mit ihr. Die echten Nummern gehören nicht in ein öffentliches Repo.
 */
const GEMESSEN = { rechnungsnummer: "042 771 088 660 417 280 55", vertragsnummer: "042 771 088" } as const;

describe("Vertragsbestätigung und Vertragsnummer (#3007, #3011)", () => {
  it("eine angekündigte Zahlung ohne Rechnungsnummer ist kein Beleg", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: null,
      vertragsnummer: ["731 908 244"],
    });
    expect(einordnung.keinBeleg).toBe(true);
    expect(einordnung.rechnungsnummer).toBe("");
    expect(einordnung.angekuendigterAbschlag).toBe(false);
  });

  it("steht die Vertragsnummer im Feld Rechnungsnummer, fällt sie weg und das Dokument ist kein Beleg", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "731 908 244 660 417 28",
      vertragsnummer: ["73190824466041728"],
    });
    expect(einordnung.keinBeleg).toBe(true);
    expect(einordnung.rechnungsnummer).toBe("");
  });

  it("die Vertragsnummer erscheint nicht als Rechnungsnummer, auch mit Bindestrichen gedruckt", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "731-908-244 660 417 28",
      vertragsnummer: ["731 908 244 660 417 28"],
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("die Zählernummer aus der Liste ist keine Rechnungsnummer, auch ohne Trennzeichen gedruckt (#3011)", () => {
    // Das Schreiben nennt Vertrags-, Kunden- und Zählernummer; die gelesene Nummer ist die Zählernummer ohne Leerzeichen
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "1234567",
      vertragsnummer: ["042 771 088", "9 876 543", "1 234 567"],
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("beschriftet das Schreiben die Nummer als Rechnungsnummer, bleibt es ein Beleg mit Hinweis (#3011)", () => {
    // Entscheidung des Maintainers vom 14.12.2026: die Beschriftung entscheidet, nicht das Merkmal „künftige Zahlung“.
    // Die gedruckte Nummer ist länger als die Vertragsnummer (das gemessene Paar aus der Abnahme) und steht als
    // Rechnungsnummer auf dem Schreiben; damit bleibt es ein Beleg mit dem Hinweis statt „Kein Beleg“.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: GEMESSEN.rechnungsnummer,
      vertragsnummer: [GEMESSEN.vertragsnummer],
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: GEMESSEN.rechnungsnummer,
      angekuendigterAbschlag: true,
    });
  });

  it("ein Treffer in der Nummernliste lässt die Nummer stehen, wenn keine künftige Forderung gemeldet ist (#3011)", () => {
    // Sie rechnet die Leistung ab, kuenftigeForderung ist false; der exakte Vergleich der Liste greift nur bei true
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      rechnungsnummer: "731908244",
      vertragsnummer: ["9 876 543", "731 908 244"],
    });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "731908244", angekuendigterAbschlag: false });
  });

  it("eine Abschlagsrechnung mit eigener Rechnungsnummer bleibt ein Beleg", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "2026-0815",
      vertragsnummer: ["731 908 244"],
    });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "2026-0815", angekuendigterAbschlag: true });
  });

  it("ein Abschlagsplan mit ausgewiesener Steuer bleibt ein Beleg und trägt den Hinweis (B3 zu #3011)", () => {
    // Das Willkommensschreiben des Versorgers beziffert den ersten Abschlag mit 19 % USt. und druckt eine Rechnungsnummer
    // mit dem gemessenen Paar (länger als die Vertragsnummer, die Vertragsnummer ist ihr Anfang); die Auslesung meldet
    // deshalb keine künftige Forderung (er ist die Rechnung über die Abschläge), und der Beleg bleibt einer. Abgerechnet
    // ist trotzdem nichts: der Hinweis gehört an den Beleg, zusätzlich zur Einordnung.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: GEMESSEN.rechnungsnummer,
      vertragsnummer: [GEMESSEN.vertragsnummer],
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: GEMESSEN.rechnungsnummer,
      angekuendigterAbschlag: true,
    });
  });

  it("eine Rechnung über eine erbrachte Leistung trägt den Hinweis nicht", () => {
    // Gegenprobe zum Abschlagsplan: Strom-Jahresrechnung mit Verbrauch, also abgerechnete Leistung
    const einordnung = belegEinordnung({
      kuenftigeForderung: false,
      abschlagszahlung: false,
      rechnungsnummer: "2026-0815",
      vertragsnummer: ["731 908 244"],
    });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "2026-0815", angekuendigterAbschlag: false });
  });

  it("eine Beilage ohne Rechnungsnummer bekommt den Hinweis nicht, auch mit Abschlagszahlung", () => {
    // „Kein Beleg?“ sagt es schon; der Hinweis am Beleg wäre dort nur eine zweite Meldung zum selben Punkt
    const einordnung = belegEinordnung({ keinBeleg: true, kuenftigeForderung: false, abschlagszahlung: true });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("eine Abschlagsrechnung, deren Betrag die KI als künftige Forderung meldet, gilt wie ein Anschreiben", () => {
    // Dieselbe Antwort wie bei der Vertragsbestätigung (kein-beleg.test.ts): künftige Forderung, Kundennummer als
    // Rechnungsnummer, Rechnungsdatum. Ein Merkmal, das nur die Rechnung trägt, gibt die Antwort nicht her; ohne eines
    // gilt die sichere Seite. Der Doku-Satz nennt diese Grenze (#3011).
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "731908244",
      vertragsnummer: ["731 908 244"],
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("eine Ankündigung mit einer Nummer, die nicht in der Liste steht, bleibt ein Beleg", () => {
    // Dann ist die gedruckte Nummer die einzige Rechnungsnummer auf dem Dokument; sie zu verwerfen hieße raten
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "4711-0815",
      vertragsnummer: ["731 908 244"],
    });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "4711-0815", angekuendigterAbschlag: true });
  });

  it("eine Beilage laut KI verliert die Vertragsnummer in der Rechnungsnummer", () => {
    // Der Kommentar über der Funktion sagt es zu: die Nummer fällt weg, sobald das Dokument ohnehin kein Beleg ist
    const einordnung = belegEinordnung({
      keinBeleg: true,
      kuenftigeForderung: false,
      rechnungsnummer: "731 908 244",
      vertragsnummer: ["731-908-244"],
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("der Mietvertrag ohne Beträge bleibt kein Beleg", () => {
    expect(belegEinordnung({ keinBeleg: true, kuenftigeForderung: false }).keinBeleg).toBe(true);
  });

  it("eine Rechnung ohne die neuen Felder bleibt, wie sie war", () => {
    const einordnung = belegEinordnung({ rechnungsnummer: "R-1042" });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "R-1042", angekuendigterAbschlag: false });
  });

  it("eine echte Rechnungsnummer bleibt neben einer anderen Vertragsnummer stehen", () => {
    const einordnung = belegEinordnung({ kuenftigeForderung: false, rechnungsnummer: "R-1042", vertragsnummer: ["731 908 244"] });
    expect(einordnung).toEqual({ keinBeleg: false, rechnungsnummer: "R-1042", angekuendigterAbschlag: false });
  });

  it("eine ältere Antwort mit einer einzelnen Nummer bleibt lesbar", () => {
    // Vor der Liste stand dort eine Nummer als Zeichenkette; gespeicherte Antworten mit diesem Feld sollen weiter gelten
    const einordnung = belegEinordnung({
      kuenftigeForderung: true,
      rechnungsnummer: "731 908 244",
      vertragsnummer: "731908244",
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("eine Zeitraum-Abrechnung trägt den Hinweis nicht, auch wenn die KI eine Abschlagszahlung meldet (#3767)", () => {
    // Jahres-/Verbrauchsabrechnung: Die Auslesung setzt `abrechnung` und meldet zusätzlich den künftigen Abschlag.
    // Der Beleg rechnet den Zeitraum ab; der Hinweis „keine abgerechnete Leistung“ wäre dort falsch.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0815",
      vertragsnummer: ["731 908 244"],
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0815",
      angekuendigterAbschlag: false,
    });
  });

  it("eine Zeitraum-Abrechnung trägt den Hinweis auch bei gemeldeter künftiger Forderung nicht (#3767)", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "2026-0816",
      vertragsnummer: ["731 908 244"],
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0816",
      angekuendigterAbschlag: false,
    });
  });

  it("ein alles-null-Objekt in abrechnung zählt nicht: der Abschlagsplan behält den Hinweis (#3767)", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0817",
      abrechnung: { aufwand: null, zahlungen: null, saldo: null },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0817",
      angekuendigterAbschlag: true,
    });
  });

  it("eine leere Zahlungsliste in abrechnung zählt nicht: der Abschlagsplan behält den Hinweis (#3767)", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0818",
      abrechnung: { aufwand: null, zahlungen: [], saldo: null },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0818",
      angekuendigterAbschlag: true,
    });
  });

  it("ein leerer Text in abrechnung zählt wie in SQL als Wert (#3767)", () => {
    // JS (`!== null`) und SQL (`jsonb_typeof(v) <> 'null'`) zählen auch „“ als Wert; der Rechenweg bildet daraus
    // keinen Betrag, aber die Grenze ist „mindestens ein nicht-null-Wert“ und nicht „ein lesbarer Betrag“.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0822",
      abrechnung: { aufwand: "", zahlungen: null, saldo: null },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0822",
      angekuendigterAbschlag: false,
    });
  });

  it("ein einzelner Wert in abrechnung zählt als Zeitraum-Abrechnung (#3767)", () => {
    // Die Grenze ist „mindestens ein nicht-null-Wert“, nicht ein vollständiges Objekt: auch nur der Saldo genügt.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0819",
      abrechnung: { aufwand: null, zahlungen: null, saldo: "0.00" },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0819",
      angekuendigterAbschlag: false,
    });
  });

  it("auch eine einzelne Zahlung in abrechnung zählt als Zeitraum-Abrechnung (#3767)", () => {
    // Die Grenze ist „mindestens ein nicht-null-Wert“ (docs/belege.md:288): eine nichtleere Zahlungsliste genügt,
    // auch wenn der Rechenweg ohne Aufwand keinen Betrag bildet.
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0821",
      abrechnung: { aufwand: null, zahlungen: ["100.00"], saldo: null },
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0821",
      angekuendigterAbschlag: false,
    });
  });

  it("ein Nicht-Objekt in abrechnung zählt nicht: der Abschlagsplan behält den Hinweis (#3767)", () => {
    const einordnung = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0820",
      abrechnung: "119.00",
    });
    expect(einordnung).toEqual({
      keinBeleg: false,
      rechnungsnummer: "2026-0820",
      angekuendigterAbschlag: true,
    });
  });

  it("eine Zeitraum-Abrechnung ohne eigene Rechnungsnummer bleibt kein Beleg (#3767)", () => {
    // Der Kein-Beleg-Pfad bleibt von der Ausnahme unberührt (docs/belege.md:294): Mit künftiger Forderung ist ein
    // Schreiben ohne eigene Nummer kein Beleg, auch wenn es einen Zeitraum abrechnet — und ebenso mit der
    // Vertragsnummer im Feld Rechnungsnummer.
    const ohneNummer = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "",
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(ohneNummer).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });

    const alsVertragsnummer = belegEinordnung({
      keinBeleg: false,
      kuenftigeForderung: true,
      rechnungsnummer: "731 908 244",
      vertragsnummer: ["731 908 244"],
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(alsVertragsnummer).toEqual({ keinBeleg: true, rechnungsnummer: "", angekuendigterAbschlag: false });
  });

  it("eine Zeitraum-Abrechnung mit eigenem Kein-Beleg-Flag bleibt kein Beleg, auch mit eigener Rechnungsnummer (#3767)", () => {
    // Widersprüchliche KI-Antwort: gefüllte Abrechnung, aber das Dokument als Kein-Beleg eingestuft. Das Flag gilt
    // unabhängig von der Rechnungsnummer (docs/belege.md:294); der Hinweis bleibt aus, weil das kein Beleg ist.
    const einordnung = belegEinordnung({
      keinBeleg: true,
      kuenftigeForderung: false,
      abschlagszahlung: true,
      rechnungsnummer: "2026-0823",
      abrechnung: { aufwand: "119.00", zahlungen: ["100.00"], saldo: "19.00" },
    });
    expect(einordnung).toEqual({ keinBeleg: true, rechnungsnummer: "2026-0823", angekuendigterAbschlag: false });
  });
});
