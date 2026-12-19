import { readFileSync } from "node:fs";
import { formatEuro } from "@haben/core";
import { describe, expect, it } from "vitest";
import { abrechnungBetraege } from "./extraction-abrechnung.ts";
import { EXTRACTION_INSTRUCTIONS, extractionSchema, toFields, type Extraction } from "./extraction-schema.ts";

/*
 * Abrechnung über einen Zeitraum (#3005): In Haben sind Vorauszahlungen und Abschläge schon beim Bezahlen Aufwand
 * (#3012). Die Abrechnung trägt daher nur die Differenz — ein Guthaben als Gutschrift über den negativen Betrag
 * („Erstattet bereits Bezahltes“), eine Nachzahlung als Beleg über den positiven. Die Kosten stehen nicht als Betrag,
 * sonst zählten die Abschläge doppelt. Geprüft wird am Ergebnis von `toFields`, weil dort der Betrag des Belegs
 * entsteht. Alle Beträge hier sind erfunden.
 */

const base: Extraction = {
  lieferant: "Beispiel Stadtwerke",
  lieferantUstId: null,
  empfaenger: null,
  empfaengerUstId: null,
  rechnungsnummer: "AB-2026-0815",
  belegdatum: "2026-01-15",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  // Der Beleg druckt als Betrag den Saldo („Ihr Guthaben 200,00“); die Kosten stehen daneben in der Abrechnung
  betraege: [{ steuersatz: "19", netto: "168.07", steuer: "31.93" }],
  brutto: "200.00",
  kategorie: "sonstiges",
  hinweis: null,
};

/** Der Betrag, den der Beleg trägt: die Summe seiner Betragszeilen */
const betrag = (felder: ReturnType<typeof toFields>): string => formatEuro(felder.amounts.reduce((summe, a) => summe + a.net + a.tax, 0));

describe("Abrechnung über einen Zeitraum: der Beleg trägt die Differenz mit Vorzeichen (#3005)", () => {
  it("ein Guthaben ist eine Gutschrift über den negativen Betrag, nicht der Aufwand", () => {
    // Aufwand 1.900,00 € minus Zahlungen 2.100,00 € = Guthaben 200,00 €
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("-200,00\u00a0€");
    expect(felder.statedGross).toBe(-20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: -16_807, tax: -3_193 }]);
    // Die Kosten stehen nirgends als Betrag, sonst zählten die Abschläge doppelt
    expect(betrag(felder)).not.toBe("1.900,00\u00a0€");
    // Der Hinweis nennt den Rechenweg; ein Vorschlag für den Differenzbeleg entsteht daneben nicht
    expect(felder.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 2.100,00\u00a0€ Zahlungen ergeben ein Guthaben von 200,00\u00a0€ — der Beleg trägt nur die Differenz von -200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("eine Nachzahlung ist ein Beleg über den positiven Betrag", () => {
    // Aufwand 1.900,00 € minus Zahlungen 1.700,00 € = Nachzahlung 200,00 €
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "1900.00", zahlungen: ["1700.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.statedGross).toBe(20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
    expect(felder.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 1.700,00\u00a0€ Zahlungen ergeben eine Nachzahlung von 200,00\u00a0€ — der Beleg trägt nur die Differenz von 200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("ohne Zahlungen bleibt es bei den Kosten, und der Hinweis zur Differenz bleibt aus", () => {
    // Reine Kostenabrechnung: der Sonderfall, den die alte Fassung verallgemeinert hat
    const felder = toFields({
      ...base,
      betraege: [{ steuersatz: "19", netto: "1596.64", steuer: "303.36" }],
      brutto: "1900.00",
      abrechnung: { aufwand: "1900.00", zahlungen: [], saldo: null },
    });
    expect(betrag(felder)).toBe("1.900,00\u00a0€");
    expect(felder.statedGross).toBe(190_000);
    expect(felder.warnings).toEqual([]);
  });

  it("ein Storno dreht beide Vorzeichen, der Saldo bleibt in sich stimmig", () => {
    // Dieselbe Abrechnung als Storno: die Zeilen stehen negativ auf dem Beleg, der Beleg ist eine Gutschrift
    const storno = toFields({
      ...base,
      istGutschrift: true,
      betraege: [{ steuersatz: "19", netto: "-168.07", steuer: "-31.93", vorzeichen: "minus" }],
      brutto: "-200.00",
      abrechnung: { aufwand: "-1900.00", zahlungen: ["-2100.00"], saldo: "-200.00" },
    });
    // Aus dem Guthaben von -200,00 € wird die Nachzahlung von +200,00 €
    expect(betrag(storno)).toBe("200,00\u00a0€");
    expect(storno.statedGross).toBe(20_000);
    expect(storno.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
    expect(storno.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 2.100,00\u00a0€ Zahlungen ergeben als Storno eine Nachzahlung von 200,00\u00a0€ — der Beleg trägt nur die Differenz von 200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
    // Und zurück: derselbe Beleg ohne Storno trägt den negativen Betrag
    const original = toFields({ ...base, abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" } });
    expect(betrag(original)).toBe("-200,00\u00a0€");
  });

  it("ein Minus an der Kostenzeile allein ist kein Storno: der Saldo entscheidet mit", () => {
    // Manche Abrechnungen drucken den Anteil als Abzug; der Saldo nennt daneben eine Nachzahlung. Dann bleibt es beim
    // Rechenweg, das Minus an der Kostenzeile ist nur die Schreibweise des Belegs.
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "-1900.00", zahlungen: ["1700.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.statedGross).toBe(20_000);
  });

  it("ohne Saldo bleibt das Minus an der Kostenzeile eine Nachzahlung, und der Hinweis nennt den fehlenden Saldo", () => {
    // Blocker 2 aus der TDD-Nachprüfung (#3062): Das Minus an der Kostenzeile allein ist kein Storno. Ohne Saldo fehlt
    // die zweite Zeile, also entscheidet der Rechenweg, und der Hinweis sagt, dass die Gegenprobe fehlt.
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "-1900.00", zahlungen: ["1700.00"], saldo: null },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.statedGross).toBe(20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
    expect(felder.warnings).toEqual([
      "Abrechnung: der Saldo fehlt — die Richtung kommt aus dem Rechenweg",
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 1.700,00\u00a0€ Zahlungen ergeben eine Nachzahlung von 200,00\u00a0€ — der Beleg trägt nur die Differenz von 200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  // Die zweite Zeile muss nicht der Saldo sein: Stehen alle Zahlungen mit Minus, ist der Beleg als Storno gedruckt. Das Modell
  // liefert auch `saldo: ""` statt `null`; ein leerer Text hat keinen Betrag und darf den Fallback auf die Zahlungen nicht
  // blockieren (#3062)
  it.each([null, ""])("ohne Saldo (%j) macht das Minus an allen Zahlungen den Storno aus", (saldo) => {
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "-1900.00", zahlungen: ["-2100.00"], saldo },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.statedGross).toBe(20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
    // Beide Sätze nennen den Storno als Grund der Richtung und den gebuchten Betrag, nicht den gedruckten Saldo (#3062)
    expect(felder.warnings).toEqual([
      "Abrechnung: der Saldo fehlt — das Minus an den Zahlungen macht den Storno aus",
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 2.100,00\u00a0€ Zahlungen ergeben als Storno eine Nachzahlung von 200,00\u00a0€ — der Beleg trägt nur die Differenz von 200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("ohne Saldo und ohne zweite Zeile bleibt der Storno am Minus der Kostenzeile", () => {
    // Blocker 1 aus der TDD-Nachprüfung (#3062): Fehlen Saldo und Zahlungen, gibt es keine zweite Zeile. Dann ist das Minus
    // der Kostenzeile die einzige Spur im Beleg, und er bleibt die Gutschrift, die er druckt — statt still ins Positive zu
    // drehen.
    const felder = toFields({
      ...base,
      istGutschrift: true,
      betraege: [{ steuersatz: "19", netto: "-1596.64", steuer: "-303.36", vorzeichen: "minus" }],
      brutto: "-1900.00",
      abrechnung: { aufwand: "-1900.00", zahlungen: [], saldo: null },
    });
    expect(betrag(felder)).toBe("-1.900,00\u00a0€");
    expect(felder.statedGross).toBe(-190_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: -159_664, tax: -30_336 }]);
    expect(felder.warnings).toEqual(["Abrechnung: ohne Saldo und ohne Zahlungen steht der Storno allein am Minus der Kostenzeile"]);
  });

  it("geht der Saldo nicht auf, bleibt die Auslesung stehen und der Hinweis nennt den Widerspruch", () => {
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: "1900.00", zahlungen: ["1700.00"], saldo: "150.00" },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 1.700,00\u00a0€ Zahlungen ergeben nicht den Saldo von 150,00\u00a0€ — bitte den Betrag prüfen",
    ]);
  });

  it("ohne Aufwand wird nicht gerechnet: der Saldo allein sagt nicht, was der Beleg trägt", () => {
    const felder = toFields({
      ...base,
      abrechnung: { aufwand: null, zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.warnings).toEqual([]);
  });

  it("ein Guthaben bleibt ein Guthaben, auch wenn das Modell den Haken istGutschrift setzt", () => {
    // Derselbe Beleg wie oben, nur mit dem Haken: bei einer Abrechnung entscheidet der Rechenweg, nicht der Belegkopf
    const felder = toFields({
      ...base,
      istGutschrift: true,
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("-200,00\u00a0€");
    expect(felder.statedGross).toBe(-20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: -16_807, tax: -3_193 }]);
    expect(felder.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 2.100,00\u00a0€ Zahlungen ergeben ein Guthaben von 200,00\u00a0€ — der Beleg trägt nur die Differenz von -200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("eine Nachzahlung bleibt eine Nachzahlung, auch wenn das Modell den Haken istGutschrift setzt", () => {
    const felder = toFields({
      ...base,
      istGutschrift: true,
      abrechnung: { aufwand: "1900.00", zahlungen: ["1700.00"], saldo: "200.00" },
    });
    expect(betrag(felder)).toBe("200,00\u00a0€");
    expect(felder.statedGross).toBe(20_000);
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
    expect(felder.warnings).toEqual([
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 1.700,00\u00a0€ Zahlungen ergeben eine Nachzahlung von 200,00\u00a0€ — der Beleg trägt nur die Differenz von 200,00\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("der Storno steht im gedruckten Minus der Zeilen, nicht am Haken", () => {
    // Ohne istGutschrift, aber die Abrechnung ist mit Minus gedruckt: die Richtung kehrt trotzdem um
    const storno = toFields({
      ...base,
      istGutschrift: false,
      betraege: [{ steuersatz: "19", netto: "-168.07", steuer: "-31.93", vorzeichen: "minus" }],
      brutto: "-200.00",
      abrechnung: { aufwand: "-1900.00", zahlungen: ["-2100.00"], saldo: "-200.00" },
    });
    expect(betrag(storno)).toBe("200,00\u00a0€");
    expect(storno.statedGross).toBe(20_000);
    expect(storno.amounts).toEqual([{ taxRate: 1900, net: 16_807, tax: 3_193 }]);
  });

  it("die Anweisung nimmt bei einem Storno das Minus an allen drei Zeilen mit, und genau so wird er erkannt", () => {
    // Blocker 1 aus der TDD-Nachprüfung (#3062): Die Anweisung sagt dem Modell, den Saldo ohne Minus zu schreiben; ein
    // Storno, der die Vorzeichen nach Vorschrift weglässt, war vom Original nicht zu unterscheiden. Jetzt nennt Anweisung
    // und Feldbeschreibung die Ausnahme, und die Eingabe, die daraus folgt, dreht die Richtung.
    expect(EXTRACTION_INSTRUCTIONS).toContain("nimm es dann an aufwand, zahlungen und saldo mit");
    expect(readFileSync(new URL("./extraction-abrechnung.ts", import.meta.url), "utf8")).toContain("bei einem Storno mit dem gedruckten Minus");
    const storno = toFields({
      ...base,
      istGutschrift: false,
      betraege: [{ steuersatz: "19", netto: "-168.07", steuer: "-31.93", vorzeichen: "minus" }],
      brutto: "-200.00",
      abrechnung: { aufwand: "-1900.00", zahlungen: ["-2100.00"], saldo: "-200.00" },
    });
    expect(betrag(storno)).toBe("200,00\u00a0€");
    expect(storno.statedGross).toBe(20_000);
  });

  it("die Anweisung lässt das Modell die drei Zeilen vortragen statt zwischen ihnen zu entscheiden", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain("trage die Zeilen in abrechnung ein");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Als betraege und als brutto nimm bei einer solchen Abrechnung den Saldo, nicht die Kosten");
  });

  it("die Anweisung lässt die Kostenzeilen in positionen stehen (#3005)", () => {
    // Befund t_916da06b: Die Anweisung verlangte „setze positionen auf null“. Das Modell befolgte sie, die Abrechnung
    // stand ohne Aufstellung da, und die Kostenprobe sperrte das Buchen. Die Kostenzeilen gehören nach positionen;
    // null bleibt nur für den Beleg, der keine Kostenart einzeln nennt. Die Zeilen sind die Aufstellung, der Saldo
    // bleibt der Betrag des Belegs (#3005, extraction-positionen.ts).
    expect(EXTRACTION_INSTRUCTIONS).toContain("Die Kostenzeilen trägst du trotzdem in positionen ein");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Netto plus Steuer der Zeilen muss den Aufwand ergeben");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Nennt der Beleg nur eine Kostensumme ohne einzelne Kostenarten, setze positionen auf null");
    expect(EXTRACTION_INSTRUCTIONS).not.toContain("und setze positionen auf null: Die Kosten stehen nur in abrechnung");
    // Anweisung und Feldbeschreibung gehen beide ans Modell; sie müssen dasselbe sagen
    const beschreibung = extractionSchema.shape.positionen.description ?? "";
    expect(beschreibung).toContain("bei einer Abrechnung");
    expect(beschreibung).toContain("Kostenzeilen des Zeitraums");
  });

  it("die Anweisung nimmt bei einer Abrechnung den Haken aus dem Spiel und nennt den Storno", () => {
    expect(EXTRACTION_INSTRUCTIONS).toContain("Bei einer Abrechnung lass istGutschrift false");
    expect(EXTRACTION_INSTRUCTIONS).toContain("Ein Storno druckt die Beträge mit Minus");
  });
});

describe("Abrechnung mit mehreren Steuersätzen: die Aufteilung bleibt, die Richtung dreht (#3005)", () => {
  // Betriebskostenabrechnung: 19 % Strom und 7 % Wasser, zusammen der Saldo von 200,00 €
  const zweiSaetze = [
    { steuersatz: "19" as const, netto: "84.03", steuer: "15.97" },
    { steuersatz: "7" as const, netto: "93.46", steuer: "6.54" },
  ];

  it("ein Guthaben trägt beide Zeilen negativ", () => {
    const felder = toFields({
      ...base,
      betraege: zweiSaetze,
      brutto: "200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    // Die Aufteilung des Modells bleibt, nur die Richtung kommt vom Rechenweg
    expect(felder.amounts).toEqual([
      { taxRate: 1900, net: -8_403, tax: -1_597 },
      { taxRate: 700, net: -9_346, tax: -654 },
    ]);
    expect(betrag(felder)).toBe("-200,00\u00a0€");
    expect(felder.statedGross).toBe(-20_000);
  });

  it("eine Nachzahlung trägt beide Zeilen positiv", () => {
    const felder = toFields({
      ...base,
      betraege: zweiSaetze,
      brutto: "200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["1700.00"], saldo: "200.00" },
    });
    expect(felder.amounts).toEqual([
      { taxRate: 1900, net: 8_403, tax: 1_597 },
      { taxRate: 700, net: 9_346, tax: 654 },
    ]);
    expect(felder.statedGross).toBe(20_000);
    // Die Aufteilung geht auf: Ohne diese Zusicherung wäre der Fall auf dem Stand davor ebenso grün, weil der Rückfall
    // zufällig dieselben Zeilen liefert (#3062)
    expect(felder.warnings.some((w) => w.includes("lässt sich nicht aufteilen"))).toBe(false);
  });

  it("eine 0 %-Zeile geht mit: Netto negativ, Steuer 0 ohne −0", () => {
    // Betriebskostenabrechnung mit einem Posten ohne Umsatzsteuer (#3005): Die Richtung dreht auch die 0 %-Zeile
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "19" as const, netto: "84.03", steuer: "15.97" },
        { steuersatz: "0" as const, netto: "100.00", steuer: "0.00" },
      ],
      brutto: "200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(felder.amounts).toEqual([
      { taxRate: 1900, net: -8_403, tax: -1_597 },
      { taxRate: 0, net: -10_000, tax: 0 },
    ]);
    // `-0` wäre ein Vorzeichen am Nulleintrag; die 0 %-Zeile trägt keins
    expect(Object.is(felder.amounts[1]?.tax, -0)).toBe(false);
    expect(felder.statedGross).toBe(-20_000);
  });

  it("passt die Summe der Zeilen nicht zum Saldo, bleibt die Auslesung stehen", () => {
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "19" as const, netto: "84.03", steuer: "15.97" },
        { steuersatz: "7" as const, netto: "60.00", steuer: "4.20" },
      ],
      brutto: "200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 200,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
  });
});

describe("Abrechnung, in der die Betragszeilen die Kosten sind (#3062)", () => {
  // Wasserabrechnung wie im Abnahmelauf: 7 % Wasser, 0 % Abwasser, daneben der Saldo aus Aufwand und Abschlägen. Das
  // Modell legt die Kosten in die Betragszeilen, obwohl dort der Saldo gehört. Alle Beträge hier sind erfunden.
  const kosten = [
    { steuersatz: "7" as const, netto: "240.00", steuer: "16.80" },
    { steuersatz: "0" as const, netto: "90.00", steuer: "0.00" },
  ];

  it("ein Guthaben: der Betrag bleibt der Rechenweg, die Kosten sind nur die Aufteilung", () => {
    // Aufwand 346,80 € (Wasser 256,80 + Abwasser 90,00) minus Zahlungen 380,00 € = Guthaben 33,20 €
    const felder = toFields({
      ...base,
      betraege: kosten,
      brutto: "33.20",
      abrechnung: { aufwand: "346.80", zahlungen: ["380.00"], saldo: "33.20" },
    });
    // Die Kostensumme steht nirgends als Betrag; gebucht wird das Guthaben, im Verhältnis der Nettokosten geteilt
    expect(felder.amounts).toEqual([
      { taxRate: 700, net: -2_257, tax: -158 },
      { taxRate: 0, net: -905, tax: 0 },
    ]);
    expect(betrag(felder)).toBe("-33,20\u00a0€");
    expect(felder.statedGross).toBe(-3_320);
    // Kein Widerspruch mehr: Betrag und Betragszeilen ergeben dasselbe, die Kostensumme taucht nur in den Hinweisen auf
    expect(felder.warnings).not.toContain("Summe aus Netto und Steuer weicht vom Gesamtbetrag ab");
    expect(felder.warnings.some((w) => w.includes("lässt sich nicht aufteilen"))).toBe(false);
    expect(felder.warnings).toEqual([
      "Abrechnung: die Betragszeilen sind die Kosten von 346,80\u00a0€, nicht der Saldo — die Differenz von 33,20\u00a0€ ist im Verhältnis der Kosten auf die Steuersätze verteilt",
      "Abrechnung: 346,80\u00a0€ Aufwand und 380,00\u00a0€ Zahlungen ergeben ein Guthaben von 33,20\u00a0€ — der Beleg trägt nur die Differenz von -33,20\u00a0€. Die Vorauszahlungen bucht Haben bei der Zahlung; sind sie bei dir noch nicht gebucht, buche zuerst sie.",
    ]);
  });

  it("eine Nachzahlung: derselbe Aufbau, dieselbe Regel, positives Vorzeichen", () => {
    // Aufwand 346,80 € minus Zahlungen 300,00 € = Nachzahlung 46,80 €
    const felder = toFields({
      ...base,
      betraege: kosten,
      brutto: "46.80",
      abrechnung: { aufwand: "346.80", zahlungen: ["300.00"], saldo: "46.80" },
    });
    expect(felder.amounts).toEqual([
      { taxRate: 700, net: 3_181, tax: 223 },
      { taxRate: 0, net: 1_276, tax: 0 },
    ]);
    expect(betrag(felder)).toBe("46,80\u00a0€");
    expect(felder.statedGross).toBe(4_680);
    expect(felder.warnings.some((w) => w.includes("lässt sich nicht aufteilen"))).toBe(false);
  });

  it("die Aufteilung addiert sich centgenau auf die Differenz, auch bei ungeraden Verhältnissen", () => {
    // Drei Sätze mit krummen Anteilen: 19 %, 7 % und 0 %
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "19" as const, netto: "100.00", steuer: "19.00" },
        { steuersatz: "7" as const, netto: "70.00", steuer: "4.90" },
        { steuersatz: "0" as const, netto: "30.00", steuer: "0.00" },
      ],
      brutto: "11.11",
      abrechnung: { aufwand: "223.90", zahlungen: ["212.79"], saldo: "11.11" },
    });
    expect(betrag(felder)).toBe("11,11\u00a0€");
    expect(felder.amounts.map((a) => a.taxRate)).toEqual([1900, 700, 0]);
  });

  it("rundet die Vorsteuer je Satz einmal, nicht je Kostenposition", () => {
    // Zehn Betragszeilen zu 19 % sind die Kosten des Zeitraums (Aufwand 1.190,00 €), die Differenz beträgt 100,00 €: Je
    // Zeile gerundet ergäben sich 10 × 0,16 € = 16,00 € Vorsteuer, auf der Summe des Satzes sind es 15,97 € (#3212). Eine
    // einzige Zeile trägt den Fall nicht: Dann rechnet Haben Netto und Steuer aus dem Betrag selbst und berührt die
    // Gruppierung in `alsBetraege` gar nicht (#3212, Gegenprobe des Prüfers).
    const felder = toFields({
      ...base,
      betraege: Array.from({ length: 10 }, () => ({ steuersatz: "19" as const, netto: "100.00", steuer: "19.00" })),
      brutto: "100.00",
      abrechnung: { aufwand: "1190.00", zahlungen: ["1090.00"], saldo: "100.00" },
    });
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 8_403, tax: 1_597 }]);
    expect(betrag(felder)).toBe("100,00\u00a0€");
  });

  it("abrechnungBetraege teilt dieselben zehn Positionen und rundet je Satz einmal", () => {
    // Weg von beleg-eingabe.ts: Die Kostenpositionen zu 19 % stehen gegen den Merker mit der Differenz von 100,00 €; die
    // Betragszeilen selbst sind hier je Position 100,00 € netto plus 19,00 € Steuer (dieselben zehn Zeilen wie oben).
    const felder = toFields({
      ...base,
      betraege: Array.from({ length: 10 }, () => ({ steuersatz: "19" as const, netto: "100.00", steuer: "19.00" })),
      brutto: "100.00",
      abrechnung: { aufwand: "1190.00", zahlungen: ["1090.00"], saldo: "100.00" },
    });
    const kosten = Array.from({ length: 10 }, () => ({ taxRate: 1900, net: 10_000, tax: 1_900 }));
    expect(abrechnungBetraege(kosten, felder.abrechnung!)).toEqual([{ taxRate: 1900, net: 8_403, tax: 1_597 }]);
  });

  it("sind die Zeilen weder Betrag noch Aufwand, bleibt die Auslesung stehen", () => {
    const felder = toFields({
      ...base,
      betraege: kosten,
      brutto: "33.20",
      abrechnung: { aufwand: "500.00", zahlungen: ["380.00"], saldo: "120.00" },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 120,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
  });

  it("lauter Nullzeilen bei Aufwand 0: die Differenz hat keinen Verteilschlüssel, es wird nicht aufgeteilt", () => {
    // Aufwand 0,00 € (0 % und 19 % ohne Betrag), dazu 500,00 € Zahlungen: der Rechenweg ist −500,00 €. Nullzeilen tragen
    // kein Gewicht, `distribute` liefert lauter Nullen — eine Aufteilung wäre an dieser Stelle geraten, und der Hinweis
    // behauptete dann, die Kosten von 0,00 € seien verteilt (#3062). Erwartet wird der Weg „lässt sich nicht aufteilen".
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "-500.00",
      abrechnung: { aufwand: "0.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 500,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
    // Keine erfundene Aufteilung, die sich als Kostenaufteilung ausgibt, und keine Richtung aus dem Rechenweg behauptet
    expect(felder.warnings.some((w) => w.includes("die Betragszeilen sind die Kosten"))).toBe(false);
    expect(felder.warnings.some((w) => w.includes("Guthaben") || w.includes("Nachzahlung"))).toBe(false);
    // Die Betragszeilen bleiben, wie das Modell sie gelesen hat: 0/0, kein verteiltes Netto und keine verteilte Steuer
    expect(felder.amounts).toEqual([
      { taxRate: 0, net: 0, tax: 0 },
      { taxRate: 1900, net: 0, tax: 0 },
    ]);
    // Ohne gelesenen Betrag bleibt der Belegkopf ohne Zahl: dann wird auch kein Vorzeichen gesetzt
    const ohneBrutto = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: null,
      abrechnung: { aufwand: "0.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(ohneBrutto.statedGross).toBeNull();
    expect(ohneBrutto.amounts).toEqual([
      { taxRate: 0, net: 0, tax: 0 },
      { taxRate: 1900, net: 0, tax: 0 },
    ]);
  });

  it("eine Zeile mit Netto 0 und Steuer allein trägt kein Gewicht: keine Verteilung auf 0", () => {
    // Gewicht sind die Nettokosten (#3005 Punkt 3). Eine Zeile mit 0 € netto und ausgewiesener Steuer hat kein
    // Nettogewicht; sind alle Gewichte null, liefert `distribute` lauter Nullen, und die Auslesung bleibt stehen, statt
    // eine Aufteilung von 0 € zu behaupten (#3062).
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "19" as const, netto: "0.00", steuer: "10.00" },
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "-490.00",
      abrechnung: { aufwand: "10.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 490,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
    expect(felder.amounts).toEqual([
      { taxRate: 1900, net: 0, tax: 1_000 },
      { taxRate: 0, net: 0, tax: 0 },
    ]);
  });

  it("Nullzeilen bei Aufwand 0: das Feld „Gesamt laut Beleg“ trägt das Vorzeichen des Rechenwegs", () => {
    // Aufwand 0,00 € (0 % und 19 % ohne Betrag), dazu 500,00 € Zahlungen: der Rechenweg ist −500,00 €, also ein Guthaben.
    // Die Betragszeilen summieren sich zu null und tragen damit keine Richtung; das Kennzeichen „Gutschrift zu unseren
    // Gunsten“ bleibt false, weil der Beleg selbst keine Gutschrift ist. Mit seinem Vorzeichen stünde im Feld „Gesamt laut
    // Beleg“ +500,00 € gegen den eigenen Rechenweg (#3062).
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "-500.00",
      abrechnung: { aufwand: "0.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(felder.statedGross).toBe(-50_000);
  });

  it("Aufwand 0 mit genau einer Nullzeile: die Regel hängt an den Zeilen, nicht an ihrer Zahl", () => {
    // Dieselbe Abrechnung wie oben, aber das Modell liefert nur einen Satz ohne Betrag. Eine Nullzeile trägt kein Gewicht,
    // und aus dem Betrag einen Steuersatz zu erfinden, den der Beleg nicht ausweist, wäre geraten — die Ein-Satz-Rechnung
    // darf deshalb nicht in den Zweig fallen, der Netto und Steuer aus dem Betrag rechnet (#3062).
    const felder = toFields({
      ...base,
      betraege: [{ steuersatz: "19" as const, netto: "0.00", steuer: "0.00" }],
      brutto: "-500.00",
      abrechnung: { aufwand: "0.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 500,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
    // Keine erfundene Steuer: die Zeile bleibt bei 0/0, nicht bei −420,16 € netto mit −79,84 € Steuer
    expect(felder.amounts).toEqual([{ taxRate: 1900, net: 0, tax: 0 }]);
    expect(felder.statedGross).toBe(-50_000);
    expect(felder.warnings.some((w) => w.includes("die Betragszeilen sind die Kosten"))).toBe(false);
  });

  it("ein Storno bei Nullsumme: die Umkehr kommt aus dem Storno, nicht aus den Zeilen", () => {
    // Die Betragszeilen stehen bei null (0 % und 19 % ohne Betrag), die Abrechnung ist als Storno gedruckt: −1.900,00 €
    // Aufwand, −2.100,00 € Zahlungen, Saldo −200,00 €. Keine Zeile trägt eine Richtung; der Rechenweg ergibt ein Guthaben
    // von 200,00 €, und der Storno kehrt ihn um. Gebucht wird +200,00 € — das gedruckte Minus am Saldo ist die Spur des
    // Stornos, nicht die Richtung des Betrags (#3062).
    const storno = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "-200.00",
      abrechnung: { aufwand: "-1900.00", zahlungen: ["-2100.00"], saldo: "-200.00" },
    });
    expect(storno.statedGross).toBe(20_000);
    expect(storno.amounts).toEqual([
      { taxRate: 0, net: 0, tax: 0 },
      { taxRate: 1900, net: 0, tax: 0 },
    ]);
    // Und die Gegenprobe: derselbe Beleg ohne Storno trägt das Guthaben, also das gedruckte Minus
    const original = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "-200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "200.00" },
    });
    expect(original.statedGross).toBe(-20_000);
  });

  it("ohne gelesenen Gesamtbetrag trägt der Rechenweg den Betrag, auch wenn die Zeilen die Kosten sind", () => {
    // `brutto: null` — das Modell hat den Gesamtbetrag nicht gelesen —, die Betragszeilen sind die Kosten von 346,80 €, ihre
    // Summe ist also ungleich 0. Der Betrag des Belegs kommt aus dem Rechenweg (−33,20 €) und trägt dessen Vorzeichen; die
    // fehlende Zahl am Kopf ist kein Grund für „Gesamtbetrag nicht lesbar“, weil an einer Abrechnung kein Kopfbetrag hängt
    // (#3062).
    const felder = toFields({
      ...base,
      betraege: kosten,
      brutto: null,
      abrechnung: { aufwand: "346.80", zahlungen: ["380.00"], saldo: "33.20" },
    });
    expect(felder.statedGross).toBe(-3_320);
    expect(betrag(felder)).toBe("-33,20\u00a0€");
    expect(felder.amounts).toEqual([
      { taxRate: 700, net: -2_257, tax: -158 },
      { taxRate: 0, net: -905, tax: 0 },
    ]);
    expect(felder.warnings).not.toContain("Gesamtbetrag nicht lesbar");
  });

  it("widerspricht der Saldo dem Rechenweg, gibt auch die Nullsumme keine Richtung her", () => {
    // Die Betragszeilen stehen bei null, der Rechenweg wäre ein Guthaben von 200,00 €, der gedruckte Saldo nennt aber
    // 150,00 €. `abrechnungLesen` verwirft den Rechenweg und nennt den Widerspruch; die Richtung darf dann nicht aus der
    // verworfenen Rechnung kommen — sonst trüge „Gesamt laut Beleg“ ein Minus, das niemand belegt. Es gilt der Belegkopf,
    // also die gelesene Zahl +200,00 € (#3062).
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "200.00",
      abrechnung: { aufwand: "1900.00", zahlungen: ["2100.00"], saldo: "150.00" },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: 1.900,00\u00a0€ Aufwand und 2.100,00\u00a0€ Zahlungen ergeben nicht den Saldo von 150,00\u00a0€ — bitte den Betrag prüfen",
    );
    expect(felder.statedGross).toBe(20_000);
    expect(felder.amounts).toEqual([
      { taxRate: 0, net: 0, tax: 0 },
      { taxRate: 1900, net: 0, tax: 0 },
    ]);
  });

  it("Nullsumme mit positiv gelesenem Betrag: das Vorzeichen kommt aus dem Rechenweg, nicht aus der gelesenen Zahl", () => {
    // Das Modell liest den Betrag +500,00 €, der Rechenweg ist aber 0,00 € Aufwand minus 500,00 € Zahlungen = −500,00 €.
    // Die Betragszeilen stehen bei 0/0 und tragen keine Richtung; die gelesene Zahl darf das Vorzeichen nicht vorgeben
    // (#3062): „Gesamt laut Beleg“ trägt hier das Minus des Rechenwegs, nicht das Plus aus dem Belegkopf.
    const felder = toFields({
      ...base,
      betraege: [
        { steuersatz: "0" as const, netto: "0.00", steuer: "0.00" },
        { steuersatz: "19" as const, netto: "0.00", steuer: "0.00" },
      ],
      brutto: "500.00",
      abrechnung: { aufwand: "0.00", zahlungen: ["500.00"], saldo: null },
    });
    expect(felder.warnings).toContain(
      "Abrechnung: die Differenz von 500,00\u00a0€ lässt sich nicht auf die Steuersätze des Belegs aufteilen — bitte Netto und Steuer prüfen",
    );
    expect(felder.statedGross).toBe(-50_000);
    expect(felder.amounts).toEqual([
      { taxRate: 0, net: 0, tax: 0 },
      { taxRate: 1900, net: 0, tax: 0 },
    ]);
  });
});
