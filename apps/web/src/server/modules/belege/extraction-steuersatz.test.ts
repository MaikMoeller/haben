import { describe, expect, it } from "vitest";
import { extractionSchema, toFields, type Extraction } from "./extraction-schema.ts";
import { hinweiseAmBeleg } from "./steuersatz-lesen.ts";

/*
 * Weitere ausgewiesene Steuersätze in der KI-Auslesung (#2805): Die KI liefert den Satz als Dezimaltext, Haben rechnet ihn
 * für Beträge und Belegzeilen gleich in Basispunkte um. Was fehlt, nicht lesbar ist oder über 25 % liegt, wird ein Hinweis
 * ohne Betrag, nie 0 % oder ein anderer Satz. Ob ein Satz gebucht werden darf, prüft weiter der Beleg.
 */

const basis: Extraction = {
  lieferant: "Musterhandel",
  lieferantUstId: null,
  empfaenger: null,
  empfaengerUstId: null,
  rechnungsnummer: "R-1",
  belegdatum: "2026-09-30",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  betraege: [],
  brutto: null,
  kategorie: "sonstiges",
  hinweis: null,
};

type Betrag = Extraction["betraege"][number];
const zeile = (steuersatz: string, netto: string, steuer: string, vorzeichen: Betrag["vorzeichen"] = "plus") =>
  ({ steuersatz, netto, steuer, vorzeichen }) as Betrag;
const position = (beschreibung: string, steuersatz: string, netto: string) =>
  ({ beschreibung, steuersatz, netto }) as NonNullable<Extraction["positionen"]>[number];

/** Durch das gemeinsame Schema wie bei jedem Anbieter, dann in Belegfelder */
const felder = (extraction: Partial<Extraction>) => toFields(extractionSchema.parse({ ...basis, ...extraction }));

/** Was bei ausländischer Umsatzsteuer hilft; an einer gelesenen Steuer ohne Position hielte das Buchen an */
const bruttoNull = (zeilen: string) => `Stell „Beträge“ auf „Brutto“, wähle den Satz 0 % und entferne in den Summen ${zeilen}`;
/** Die Hinweise zu eigenen Sätzen, wie sie auch eine E-Rechnung bekommt (e-rechnung-felder.test.ts) */
const eigenerSatz = (satz: string) =>
  `${satz}: Vorsteuer gibt es nur, wenn das der Durchschnittssatz eines Land- oder Forstwirts ist (§\u00a024 UStG); dann setz den Haken unter den Positionen. Ausländische Umsatzsteuer, etwa aus Österreich, ist keine Vorsteuer: ${bruttoNull(`die Zeile zu ${satz}`)}`;
const mehrereEigene = (saetze: string) =>
  `${saetze}: Haben bucht höchstens einen eigenen Satz je Beleg. Ausländische Umsatzsteuer, etwa aus Österreich, ist keine Vorsteuer: ${bruttoNull(`die Zeilen zu ${saetze}`)}`;

describe("Ausgewiesener Steuersatz in Basispunkten (#2805)", () => {
  it.each([
    ["19", "19.00", "119.00", 1900, 1900],
    ["16", "16.00", "116.00", 1600, 1600],
    ["7.8", "7.80", "107.80", 780, 780],
    ["20", "20.00", "120.00", 2000, 2000],
    ["10", "10.00", "110.00", 1000, 1000],
    ["13", "13.00", "113.00", 1300, 1300],
    ["4.9", "4.90", "104.90", 490, 490],
  ])("%s %% auf 100,00 € netto, in Beträgen und Belegzeilen", (satz, steuer, brutto, taxRate, tax) => {
    const gelesen = felder({ betraege: [zeile(satz, "100.00", steuer)], brutto, positionen: [position("Ware", satz, "100.00")] });
    expect(gelesen.amounts).toEqual([{ taxRate, net: 10_000, tax }]);
    expect(gelesen.positionen).toEqual([{ description: "Ware", taxRate, net: 10_000 }]);
    expect(gelesen.statedGross).toBe(10_000 + tax);
  });

  it.each(["4,9", "4.9", "4.90", " 4,90 % "])("„%s“ sind 490 Basispunkte", (satz) => {
    const gelesen = felder({ betraege: [zeile(satz, "100.00", "4.90")], brutto: "104.90", positionen: [position("Ware", satz, "100.00")] });
    expect(gelesen.amounts).toEqual([{ taxRate: 490, net: 10_000, tax: 490 }]);
    expect(gelesen.positionen).toEqual([{ description: "Ware", taxRate: 490, net: 10_000 }]);
    expect(gelesen.warnings).toEqual([eigenerSatz("4,9\u00a0%")]);
  });

  it("hält vier Sätze auf einem Beleg getrennt", () => {
    const gelesen = felder({
      betraege: [zeile("20", "100.00", "20.00"), zeile("10", "100.00", "10.00"), zeile("13", "100.00", "13.00"), zeile("4.9", "100.00", "4.90")],
      brutto: "447.90",
    });
    expect(gelesen.amounts).toEqual([
      { taxRate: 2000, net: 10_000, tax: 2000 },
      { taxRate: 1000, net: 10_000, tax: 1000 },
      { taxRate: 1300, net: 10_000, tax: 1300 },
      { taxRate: 490, net: 10_000, tax: 490 },
    ]);
    expect(gelesen.statedGross).toBe(44_790);
    expect(gelesen.warnings).toEqual([mehrereEigene("20\u00a0% und 10\u00a0% und 13\u00a0% und 4,9\u00a0%")]);
  });

  it("Gutschrift zu 4,9 % bleibt negativ", () => {
    const gelesen = felder({ istGutschrift: true, betraege: [zeile("4.9", "100.00", "4.90", "minus")], brutto: "104.90" });
    expect(gelesen.amounts).toEqual([{ taxRate: 490, net: -10_000, tax: -490 }]);
    expect(gelesen.statedGross).toBe(-10_490);
  });

  it("die Gegenproben greifen auch bei einem weiteren Satz und nennen ihn deutsch geschrieben", () => {
    const gelesen = felder({
      betraege: [zeile("7.8", "100.00", "7.80")],
      brutto: "110.00",
      positionen: [position("Holz", "7.8", "90.00"), position("Honig", "4.9", "10.00")],
    });
    expect(gelesen.positionen).toBeUndefined();
    expect(gelesen.warnings).toContain("Summe aus Netto und Steuer weicht vom Gesamtbetrag ab");
    expect(gelesen.warnings).toContain("Belegzeilen passen nicht zur Summe bei 7,8 %: Zeilen 90,00\u00a0€, Beleg 100,00\u00a0€");
    expect(gelesen.warnings).toContain("Belegzeile „Honig“ zu 4,9 % gehört zu keinem ausgewiesenen Steuersatz");
    const doppelt = felder({ betraege: [zeile("7,8", "100.00", "7.80"), zeile("7.80", "50.00", "3.90")], brutto: "161.70" });
    expect(doppelt.warnings).toContain("Steuersatz 7,8 % steht zweimal in den Beträgen: bitte in einer Zeile zusammenfassen");
    expect(felder({ betraege: [zeile("7.8", "1.234", "7.80")] }).warnings).toContain("Betrag zu 7,8 % nicht lesbar");
  });

  it("19, 7 und ausgewiesene 0 % bleiben wie bisher, ohne neuen Hinweis", () => {
    const gelesen = felder({
      betraege: [zeile("19", "100.00", "19.00"), zeile("7", "50.00", "3.50"), zeile("0", "10.00", "0.00")],
      brutto: "182.50",
      positionen: [position("Gerät", "19", "100.00"), position("Buch", "7", "50.00"), position("Pfand", "0", "10.00")],
    });
    expect(gelesen.amounts).toEqual([
      { taxRate: 1900, net: 10_000, tax: 1900 },
      { taxRate: 700, net: 5000, tax: 350 },
      { taxRate: 0, net: 1000, tax: 0 },
    ]);
    expect(gelesen.positionen).toHaveLength(3);
    expect(gelesen.warnings).toEqual([]);
  });

  it("in Fremdwährung gibt es keinen eigenen Satz: Der Hinweis bittet nicht um eine Bestätigung", () => {
    const gelesen = felder({ waehrung: "CHF", betraege: [zeile("8.1", "100.00", "8.10")], brutto: "108.10" });
    expect(gelesen.amounts).toEqual([{ taxRate: 810, net: 10_000, tax: 810 }]);
    expect(gelesen.warnings[0]).toBe(`8,1\u00a0%: Ausländische Umsatzsteuer ist keine Vorsteuer. ${bruttoNull("die Zeile zu 8,1\u00a0%")}`);
  });

  it("die Bitte um den Kurs bleibt am Beleg, bis es einen gibt; der Hinweis zum Satz bleibt immer", () => {
    const gelesen = felder({ waehrung: "CHF", betraege: [zeile("8.1", "100.00", "8.10")], brutto: "108.10" });
    const [satz] = gelesen.warnings;
    expect(hinweiseAmBeleg(gelesen, false, true)).toEqual([satz, "Währung CHF: bitte den Umrechnungskurs eintragen"]);
    expect(hinweiseAmBeleg(gelesen, true, true)).toEqual([satz]);
  });

  it("16 und 5 % sind im 2. Halbjahr 2020 Vorgaben; es zählt der Tag der Leistung", () => {
    const betraege = [zeile("16", "100.00", "16.00"), zeile("5", "100.00", "5.00")];
    expect(felder({ belegdatum: "2020-11-10", betraege, brutto: "221.00" }).warnings).toEqual([]);
    expect(felder({ belegdatum: "2021-01-15", leistungBis: "2020-12-20", betraege, brutto: "221.00" }).warnings).toEqual([]);
    expect(felder({ belegdatum: "2021-01-15", betraege, brutto: "221.00" }).warnings).toEqual([mehrereEigene("16\u00a0% und 5\u00a0%")]);
  });

  // Bei § 13b und Erwerb gibt es keine Bestätigung nach § 24 UStG und keine 0 % am Beleg; 19 und 7 % gelten dort unabhängig
  // vom Datum (taxRatesOn). Der Beleg weist keine Steuer aus, das Modell liest den Satz trotzdem daneben
  it.each([
    ["eu", "19", "2020-09-30"],
    ["ig_erwerb", "7", "2020-09-30"],
    ["eu", "20", "2026-09-30"],
  ] as const)("%s mit Satz %s neben 0,00 € Steuer (%s): kein Hinweis zu § 24 UStG", (reverseCharge, satz, belegdatum) => {
    const gelesen = felder({ reverseCharge, lieferantUstId: "ATU66123456", belegdatum, betraege: [zeile(satz, "100.00", "0.00")], brutto: "100.00" });
    expect(gelesen.reverseCharge).toBe(reverseCharge);
    expect(gelesen.warnings.filter((w) => /§\s24 UStG/.test(w))).toEqual([]);
  });
});

describe("Steuersatz fehlt, ist unleserlich oder wird nicht unterstützt (#2805)", () => {
  it.each(["", " ", "%", "unleserlich", "?", "19 oder 7", "-19", "7.755"])("„%s“: Hinweis mit den Beträgen, keine Betragszeile", (satz) => {
    const gelesen = felder({ betraege: [zeile(satz, "100.00", "19.00")], brutto: "119.00" });
    expect(gelesen.amounts).toEqual([]);
    expect(gelesen.warnings).toEqual([
      "Steuersatz nicht lesbar: netto 100,00\u00a0€, Steuer 19,00\u00a0€. Lies ihn am Beleg ab und ergänze die Position mit diesem Satz",
      "Summe aus Netto und Steuer weicht vom Gesamtbetrag ab",
    ]);
    expect(gelesen.statedGross).toBe(11_900);
  });

  it.each(["0", "0 %", "0,0", "0.00"])("„%s“ ist ausgewiesene Null, in Beträgen und Belegzeilen", (satz) => {
    const gelesen = felder({ betraege: [zeile(satz, "100.00", "0.00")], brutto: "100.00", positionen: [position("Versicherung", satz, "100.00")] });
    expect(gelesen.amounts).toEqual([{ taxRate: 0, net: 10_000, tax: 0 }]);
    expect(gelesen.positionen).toEqual([{ description: "Versicherung", taxRate: 0, net: 10_000 }]);
    expect(gelesen.warnings).toEqual([]);
  });

  // Auch 0,00 € Steuer machen aus einem fehlenden Satz keine 0 %: Ob der Beleg steuerfrei ist, sieht der Nutzer am Beleg nach
  it.each(["", "steuerfrei", "—"])("„%s“ mit 0,00 € Steuer: Hinweis statt Null, der Vorschlag § 13b bleibt", (satz) => {
    const beleg = { betraege: [zeile(satz, "100.00", "0.00")], brutto: "100.00", lieferantUstId: "ATU66123456" };
    const gelesen = felder(beleg);
    expect(gelesen.amounts).toEqual([]);
    expect(gelesen.warnings[0]).toBe(
      "Steuersatz nicht lesbar: netto 100,00\u00a0€, Steuer 0,00\u00a0€. Ergänze die Position; weist der Beleg keine Steuer aus, mit 0 %",
    );
    expect(gelesen.statedGross).toBe(10_000);
    expect(felder({ ...beleg, reverseCharge: "eu" }).reverseCharge).toBe("eu");
  });

  // Ist § 13b oder Erwerb vorgeschlagen, lehnt das Buchen 0 % ab: „Bei § 13b steht jede Zeile auf 19 % oder 7 %“
  it.each([
    ["eu", ""],
    ["ig_erwerb", ""],
    ["eu", "27"],
  ] as const)("%s mit Satz „%s“ neben 0,00 € Steuer: Der Hinweis rät nicht zu 0 Prozent", (reverseCharge, satz) => {
    const gelesen = felder({ reverseCharge, lieferantUstId: "ATU66123456", betraege: [zeile(satz, "100.00", "0.00")], brutto: "100.00" });
    expect(gelesen.reverseCharge).toBe(reverseCharge);
    expect(gelesen.warnings[0]).toMatch(/^Steuersatz .*netto 100,00/);
    expect(gelesen.warnings[0]).not.toMatch(/(mit|zu) 0\s%/);
    expect(gelesen.warnings[0]).toMatch(
      /\. Bei § 13b und innergemeinschaftlichem Erwerb gilt der deutsche Satz: Ergänze die Position mit dem Nettobetrag zu 19 oder 7 %$/,
    );
  });

  it("nennt auch ohne lesbaren Betrag, was zu tun ist", () => {
    expect(felder({ betraege: [zeile("", "x", "19.00")] }).warnings[0]).toBe("Steuersatz nicht lesbar. Lies ihn am Beleg ab und ergänze die Position");
    expect(felder({ betraege: [zeile("27", "x", "27.00")] }).warnings[0]).toBe(
      "Steuersatz 27\u00a0% wird nicht unterstützt. Ausländische Umsatzsteuer ist keine Vorsteuer: Ergänze die Position mit dem Bruttobetrag zu 0 %",
    );
  });

  it("27 %: derselbe Hinweis wie bei einer E-Rechnung, keine Betragszeile", () => {
    const gelesen = felder({ betraege: [zeile("27", "100.00", "27.00")], brutto: "127.00", positionen: [position("Hotel", "27", "100.00")] });
    expect(gelesen.amounts).toEqual([]);
    expect(gelesen.positionen).toBeUndefined();
    expect(gelesen.warnings).toContain(
      "Steuersatz 27\u00a0% wird nicht unterstützt: netto 100,00\u00a0€, Steuer 27,00\u00a0€. Ausländische Umsatzsteuer ist keine Vorsteuer: Ergänze die Position mit dem Bruttobetrag zu 0 %",
    );
  });

  it("die lesbaren Zeilen daneben bleiben, das Gesamt laut Beleg auch", () => {
    const gelesen = felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("", "30.00", "2.10")], brutto: "91.60" });
    expect(gelesen.amounts).toEqual([{ taxRate: 1900, net: 5000, tax: 950 }]);
    expect(gelesen.statedGross).toBe(9160);
    expect(gelesen.warnings).toContain("Summe aus Netto und Steuer weicht vom Gesamtbetrag ab");
  });

  describe("Vorzeichen des gelesenen Gesamts neben einer Zeile ohne Satz", () => {
    const gegenRichtung = "Die Beträge laufen gegen die Richtung des Belegs";

    it("die Zeile ohne Satz zählt mit, auch wenn daneben nur eine Gutschrift lesbar ist", () => {
      const gelesen = felder({ betraege: [zeile("", "100.00", "19.00"), zeile("0", "20.00", "0.00", "minus")], brutto: "99.00" });
      expect(gelesen.statedGross).toBe(9900);
      expect(gelesen.warnings).not.toContain(gegenRichtung);
    });

    it("eine Gutschrift bleibt negativ, gleich wie der Beleg sie druckt", () => {
      const betraege = [zeile("", "100.00", "19.00", "minus"), zeile("0", "20.00", "0.00")];
      for (const brutto of ["99.00", "-99.00"]) {
        const gelesen = felder({ istGutschrift: true, betraege, brutto });
        expect(gelesen.statedGross).toBe(-9900);
        expect(gelesen.warnings).not.toContain(gegenRichtung);
      }
      expect(felder({ istGutschrift: true, betraege, brutto: null }).statedGross).toBe(-9900);
    });

    it("bei einer Abrechnung gibt weiter der Rechenweg die Richtung vor, nicht die Kosten", () => {
      const gelesen = felder({
        betraege: [zeile("19", "100.00", "19.00"), zeile("", "100.00", "7.00")],
        brutto: "74.00",
        abrechnung: { aufwand: "226.00", zahlungen: ["300.00"], saldo: "74.00" },
      });
      expect(gelesen.statedGross).toBe(-7400);
    });
  });

  describe("ohne gelesenes Gesamt", () => {
    const gerechnetAus = (betrag: string) => `Kein Gesamtbetrag gelesen: ${betrag} sind aus allen gelesenen Beträgen gerechnet, prüf sie am Beleg`;

    it("rechnet Haben es aus allen Zeilen, damit der Rest nicht als ganzer Beleg gebucht wird", () => {
      const gelesen = felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("", "30.00", "2.10")] });
      expect(gelesen.amounts).toEqual([{ taxRate: 1900, net: 5000, tax: 950 }]);
      expect(gelesen.statedGross).toBe(9160);
      expect(gelesen.warnings).toEqual([expect.stringMatching(/^Steuersatz nicht lesbar: netto 30,00/), gerechnetAus("91,60\u00a0€")]);
      const zuHoch = felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("27", "100.00", "27.00")] });
      expect(zuHoch.statedGross).toBe(18_650);
    });

    it("mit dem Vorzeichen jeder Zeile, auch wenn es vom Belegkopf kommt", () => {
      expect(felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("", "30.00", "2.10", "minus")] }).statedGross).toBe(2740);
      expect(felder({ istGutschrift: true, betraege: [zeile("19", "50.00", "9.50", null), zeile("", "30.00", "2.10", null)] }).statedGross).toBe(-9160);
    });

    it("rät es nicht, wenn ein Betrag unleserlich ist oder kein Satz fehlt", () => {
      expect(felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("", "x", "2.10")] }).statedGross).toBeNull();
      expect(felder({ betraege: [zeile("19", "x", "9.50"), zeile("", "30.00", "2.10")] }).statedGross).toBeNull();
      expect(felder({ betraege: [zeile("19", "50.00", "9.50")] })).toMatchObject({ statedGross: null, warnings: [] });
    });
  });

  it("zählt eine verworfene Zeile nicht als Zeile ohne Vorzeichen", () => {
    const gelesen = felder({ betraege: [zeile("19", "50.00", "9.50"), zeile("7", "10.00", "0.70"), zeile("", "30.00", "2.10", null)], brutto: "92.30" });
    expect(gelesen.warnings.filter((w) => w.startsWith("Vorzeichen"))).toEqual([]);
  });

  it("eine Belegzeile ohne lesbaren Satz verwirft die Zeilen mit Hinweis, die Beträge je Satz bleiben", () => {
    const betraege = [zeile("19", "100.00", "19.00")];
    const ohne = felder({ betraege, brutto: "119.00", positionen: [position("Gerät", "19", "60.00"), position("Kabel", "", "40.00")] });
    expect(ohne.positionen).toBeUndefined();
    expect(ohne.amounts).toEqual([{ taxRate: 1900, net: 10_000, tax: 1900 }]);
    expect(ohne.warnings).toEqual(["Belegzeile „Kabel“: Steuersatz nicht lesbar"]);
    const zuHoch = felder({ betraege, brutto: "119.00", positionen: [position("Kabel", "27", "100.00")] });
    expect(zuHoch.warnings).toEqual(["Belegzeile „Kabel“: Steuersatz 27\u00a0% wird nicht unterstützt"]);
  });

  it("schlägt § 13b nicht vor, wenn die Zeile ohne lesbaren Satz Steuer ausweist (§ 14a Abs. 5 UStG)", () => {
    const mitSteuer = { reverseCharge: "eu" as const, lieferantUstId: "ATU66123456", brutto: "120.00" };
    expect(felder({ ...mitSteuer, betraege: [zeile("", "100.00", "20.00")] }).reverseCharge).toBeNull();
    expect(felder({ ...mitSteuer, betraege: [zeile("0", "100.00", "0.00"), zeile("", "10.00", "x")] }).reverseCharge).toBeNull();
    expect(felder({ ...mitSteuer, betraege: [zeile("0", "120.00", "0.00")] }).reverseCharge).toBe("eu");
  });

  it("eine Abrechnung legt die Differenz nicht auf den Satz, der daneben lesbar ist", () => {
    // Kosten 100,00 € zu 19 % und 100,00 € zu einem unleserlichen Satz; 119,00 € Vorauszahlung
    const gelesen = felder({
      betraege: [zeile("19", "100.00", "19.00"), zeile("", "100.00", "7.00")],
      brutto: "226.00",
      positionen: [position("Wärme", "19", "100.00"), position("Wasser", "", "100.00")],
      abrechnung: { aufwand: "226.00", zahlungen: ["119.00"], saldo: "107.00" },
    });
    expect(gelesen.amounts).toEqual([]);
    expect(gelesen.positionen).toBeUndefined();
    expect(gelesen.abrechnung).toBeNull();
    expect(gelesen.statedGross).toBe(10_700);
    expect(gelesen.warnings).toContain(
      "Abrechnung: die Differenz von 107,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — ein Steuersatz fehlt. Trag die Differenz je Steuersatz ein",
    );
  });
});
