import type { IncomingInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { fieldsFromEInvoice } from "./e-rechnung-felder.ts";
import { extractionSchema, toFields, type Extraction } from "./extraction-schema.ts";
import { hinweiseAmBeleg } from "./steuersatz-lesen.ts";

/*
 * Ausländische Steuer zu 19 % oder 7 % (#4480), etwa aus Zypern: Der Satz allein sieht aus wie deutsche Umsatzsteuer, erst das
 * Land des Rechnungsstellers zeigt den Unterschied. Der Beleg bekommt einen Hinweis, Beträge und Buchen bleiben, wie sie sind.
 * Alle Beträge und Nummern sind erfunden.
 */

const basis: Extraction = {
  lieferant: "Hotel am Hafen",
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

const zeile = (steuersatz: string, netto: string, steuer: string) => ({ steuersatz, netto, steuer, vorzeichen: "plus" as const });
const zu19 = { betraege: [zeile("19", "1000.00", "190.00")], brutto: "1190.00" };
const zu7 = { betraege: [zeile("7", "1000.00", "70.00")], brutto: "1070.00" };

/** Durch das gemeinsame Schema wie bei jedem Anbieter, dann in Belegfelder */
const felder = (extraction: Partial<Extraction>) => toFields(extractionSchema.parse({ ...basis, ...extraction }));
const warnungen = (extraction: Partial<Extraction>) => felder(extraction).warnings;

const hinweis = (land: string, zeilen = "die Zeile zu 19\u00a0%") =>
  `Rechnungssteller im Ausland (${land}): Ist das deutsche Umsatzsteuer? Ausländische ist keine Vorsteuer: Stell „Beträge“ auf „Brutto“, wähle den Satz 0 % und entferne in den Summen ${zeilen}`;

describe("Ausländische Steuer zu einem deutschen Satz (#4480)", () => {
  it.each([
    ["mit zyprischer USt-IdNr.", { lieferantUstId: "CY12345678X" }],
    ["nur mit zyprischer Anschrift", { lieferantLand: "CY" }],
    ["mit beidem", { lieferantUstId: "CY 1234 5678 X", lieferantLand: "cy" }],
  ])("Hotel in Zypern %s: Hinweis, die Beträge bleiben wie gelesen", (_, sitz) => {
    const gelesen = felder({ ...zu19, ...sitz });
    expect(gelesen.warnings).toEqual([hinweis("Zypern")]);
    expect(gelesen.amounts).toEqual([{ taxRate: 1900, net: 100_000, tax: 19_000 }]);
  });

  it("7 %, etwa IGIC auf den Kanaren und Sales Tax in Indiana, dort in Fremdwährung", () => {
    expect(warnungen({ ...zu7, lieferantLand: "ES" })).toEqual([hinweis("Spanien", "die Zeile zu 7\u00a0%")]);
    expect(warnungen({ ...zu7, waehrung: "USD", lieferantLand: "US" })).toEqual([
      hinweis("Vereinigte Staaten", "die Zeile zu 7\u00a0%"),
      "Währung USD: bitte den Umrechnungskurs eintragen",
    ]);
  });

  it.each([
    ["deutsche USt-IdNr. bei ausländischer Anschrift", { lieferantUstId: "DE123456789", lieferantLand: "CY" }],
    ["deutsche USt-IdNr., der eine Ziffer fehlt", { lieferantUstId: "DE12345678", lieferantLand: "CY" }],
    ["deutsche Anschrift ohne USt-IdNr.", { lieferantLand: "DE" }],
    ["deutsche Anschrift und statt der USt-IdNr. die Registernummer", { lieferantUstId: "HRB 12345", lieferantLand: "DE" }],
    ["weder USt-IdNr. noch Land", {}],
    ["ein Land, das keines ist", { lieferantLand: "XX" }],
    ["Text statt einer USt-IdNr.", { lieferantUstId: "BELEG OHNE", lieferantLand: null }],
  ])("kein Hinweis: %s", (_, sitz) => {
    expect(warnungen({ ...zu19, ...sitz })).toEqual([]);
  });

  it("widersprechen sich USt-IdNr. und Anschrift, gilt die USt-IdNr.", () => {
    expect(warnungen({ ...zu19, lieferantUstId: "ATU12345678", lieferantLand: "DE" })).toEqual([hinweis("Österreich")]);
  });

  it("Griechenland und Nordirland haben in der USt-IdNr. ein eigenes Kennzeichen", () => {
    expect(warnungen({ ...zu19, lieferantUstId: "EL123456789" })).toEqual([hinweis("Griechenland")]);
    expect(warnungen({ ...zu19, lieferantUstId: "XI123456789" })).toEqual([hinweis("Vereinigtes Königreich")]);
  });

  // „EU“ steht vor Nummern aus dem One-Stop-Shop; „HR“ und „FI“ sind Kennzeichen, hier aber der Anfang einer anderen Nummer
  it.each(["EU372012345", "12-3456789", "NICHT ANGEGEBEN 1", "HRB 12345", "Finanzamt 12/345/678"])(
    "„%s“ nennt kein Land: Es zählt die Anschrift",
    (lieferantUstId) => {
      expect(warnungen({ ...zu19, lieferantUstId })).toEqual([]);
      expect(warnungen({ ...zu19, lieferantUstId, lieferantLand: "CY" })).toEqual([hinweis("Zypern")]);
    },
  );

  it("ohne ausgewiesene Steuer kein Hinweis, § 13b und Erwerb bleiben vorgeschlagen", () => {
    const ohneSteuer = { lieferantUstId: "CY12345678X", brutto: "1000.00" };
    expect(warnungen({ ...ohneSteuer, betraege: [zeile("0", "1000.00", "0.00")] })).toEqual([]);
    // Widersprüchlich gelesen: Eine Zeile zu 0 % lässt sich nicht auf 0 % stellen
    expect(warnungen({ ...ohneSteuer, betraege: [zeile("0", "990.00", "10.00")] })).toEqual([]);
    for (const reverseCharge of ["eu", "ig_erwerb"] as const) {
      for (const satz of ["0", "19"]) {
        const gelesen = felder({ ...ohneSteuer, reverseCharge, betraege: [zeile(satz, "1000.00", "0.00")] });
        expect(gelesen).toMatchObject({ reverseCharge, warnings: [] });
      }
    }
  });

  it("bei § 13b entfällt nur der Hinweis von Haben, nicht was die KI selbst zum Beleg anmerkt", () => {
    const hinweis = "Rechnungssteller im Ausland, Leistungszeitraum nicht angegeben";
    const gelesen = felder({ lieferantUstId: "IE1234567T", reverseCharge: "eu", betraege: [zeile("0", "1000.00", "0.00")], brutto: "1000.00", hinweis });
    expect(gelesen.reverseCharge).toBe("eu");
    expect(hinweiseAmBeleg(gelesen, false, true, Boolean(gelesen.reverseCharge))).toEqual([hinweis]);
  });

  it("19 % neben 0,00 € Steuer ohne Vorschlag zu § 13b: kein Hinweis, es ist keine Steuer ausgewiesen", () => {
    const gelesen = felder({ lieferantUstId: "CY12345678X", betraege: [zeile("19", "1000.00", "0.00")], brutto: "1000.00" });
    expect(gelesen).toMatchObject({ reverseCharge: null, amounts: [{ taxRate: 1900, net: 100_000, tax: 0 }], warnings: [] });
  });

  it("Gutschrift aus Zypern: Auch die Steuer mit Minus bekommt den Hinweis", () => {
    const gelesen = felder({ ...zu19, betraege: [{ ...zu19.betraege[0]!, vorzeichen: "minus" }], istGutschrift: true, lieferantLand: "CY" });
    expect(gelesen.amounts).toEqual([{ taxRate: 1900, net: -100_000, tax: -19_000 }]);
    expect(gelesen.warnings).toEqual([hinweis("Zypern")]);
  });

  it("20 % aus Österreich behalten den einen Hinweis zum eigenen Satz", () => {
    const gelesen = warnungen({ lieferantUstId: "ATU12345678", lieferantLand: "AT", betraege: [zeile("20", "100.00", "20.00")], brutto: "120.00" });
    expect(gelesen).toEqual([expect.stringMatching(/^20\u00a0%: Vorsteuer gibt es nur, wenn/)]);
  });

  it("mehrere Sätze: Der Hinweis nennt nur die deutschen, die übrigen stehen im Hinweis zum eigenen Satz", () => {
    const zypern = { lieferantLand: "CY" };
    expect(warnungen({ ...zypern, betraege: [...zu19.betraege, ...zu7.betraege], brutto: "2260.00" })).toEqual([
      hinweis("Zypern", "die Zeilen zu 19\u00a0% und 7\u00a0%"),
    ]);
    expect(warnungen({ ...zypern, betraege: [...zu19.betraege, zeile("9", "100.00", "9.00")], brutto: "1299.00" })).toEqual([
      expect.stringMatching(/^9\u00a0%: .*die Zeile zu 9\u00a0%$/),
      hinweis("Zypern"),
    ]);
  });

  it("am Tag der Leistung gilt, was damals ein deutscher Satz war: 16 % im 2. Halbjahr 2020", () => {
    const zu16 = { lieferantLand: "CY", betraege: [zeile("16", "100.00", "16.00")], brutto: "116.00" };
    expect(warnungen({ ...zu16, belegdatum: "2020-11-10" })).toEqual([hinweis("Zypern", "die Zeile zu 16\u00a0%")]);
    expect(warnungen(zu16)).toEqual([expect.stringMatching(/^16\u00a0%: Vorsteuer gibt es nur, wenn/)]);
  });
});

describe("E-Rechnung aus dem Ausland zu einem deutschen Satz (#4480)", () => {
  const rechnung = (seller: Partial<IncomingInvoice["seller"]>): IncomingInvoice => ({
    syntax: "ubl",
    typeCode: "380",
    isCreditNote: false,
    number: "2026/118",
    issueDate: "2026-09-15",
    currency: "EUR",
    seller: { name: "Hotel am Hafen", ...seller },
    taxes: [{ rate: 1900, category: "S", base: 100_000, tax: 19_000 }],
    net: 100_000,
    tax: 19_000,
    rounding: 0,
    gross: 119_000,
    duePayable: 119_000,
    lines: [],
  });

  it("derselbe Hinweis aus USt-IdNr. (BT-31) oder Land (BT-40) des Verkäufers", () => {
    expect(fieldsFromEInvoice(rechnung({ vatId: "CY12345678X" })).warnings).toEqual([hinweis("Zypern")]);
    expect(fieldsFromEInvoice(rechnung({ country: "CY" })).warnings).toEqual([hinweis("Zypern")]);
    expect(fieldsFromEInvoice(rechnung({ vatId: "DE123456789", country: "CY" })).warnings).toEqual([]);
    expect(fieldsFromEInvoice(rechnung({ country: "DE" })).warnings).toEqual([]);
  });

  // § 27 Abs. 1, § 28 Abs. 1 UStG: Es gilt der Satz am Tag der Leistung, im Dezember 2020 also 16 %
  it("maßgeblich ist das Ende der Leistung (BT-74), nicht das Rechnungsdatum", () => {
    const leistung = { issueDate: "2021-01-15", serviceFrom: "2020-12-01", serviceTo: "2020-12-20" };
    const zu16 = { ...rechnung({ country: "CY" }), ...leistung, taxes: [{ rate: 1600, category: "S", base: 100_000, tax: 16_000 }], tax: 16_000 };
    expect(fieldsFromEInvoice({ ...zu16, gross: 116_000, duePayable: 116_000 }).warnings).toEqual([hinweis("Zypern", "die Zeile zu 16\u00a0%")]);
  });
});
