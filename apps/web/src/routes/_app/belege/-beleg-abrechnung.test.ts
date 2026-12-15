import { formatDecimal } from "@haben/core";
import { describe, expect, it } from "vitest";
import { type Extraction, toFields } from "../../../server/modules/belege/extraction-schema.ts";
import type { DocumentFields, DocumentRows } from "./-beleg-felder.ts";
import { positionenAusDetail } from "./-beleg-laden.ts";
import { documentFieldErrors, documentFigures, NUR_BEIM_BUCHEN } from "./-beleg-pruefung.ts";
import type { Detail } from "./-beleg-vorschau.tsx";

/*
 * Abrechnung über einen Zeitraum, aus der Auslesung bis in die Maske (#3062). Eine Wasserabrechnung druckt die Kosten des
 * Zeitraums (7 % Wasser, 0 % Abwasser) und daneben den Saldo aus Aufwand und Abschlägen. Nennt das Modell die Kosten in
 * den Betragszeilen und den Saldo als Gesamtbetrag, stand die Kostensumme als Betrag im Beleg und die Maske meldete
 * „zu viel verteilt"; buchbar war das erst, wenn man das Gesamt laut Beleg von Hand auf die Kostensumme setzte — und
 * dann zählten die Abschläge doppelt. Geprüft wird hier die Naht: die Maske wird aus `toFields` gespeist, nicht aus
 * abgeschriebenen Zahlen. Alle Beträge sind erfunden.
 */

const antwort = (zahlungen: string, saldo: string): Extraction => ({
  lieferant: "Beispiel Wasserwerke",
  lieferantUstId: null,
  empfaenger: null,
  empfaengerUstId: null,
  rechnungsnummer: "WA-2026-4711",
  belegdatum: "2026-09-30",
  faelligAm: null,
  waehrung: "EUR",
  istGutschrift: false,
  // Die Kosten des Zeitraums: 7 % Wasser und 0 % Abwasser, zusammen der Aufwand von 346,80 €
  betraege: [
    { steuersatz: "7", netto: "240.00", steuer: "16.80" },
    { steuersatz: "0", netto: "90.00", steuer: "0.00" },
  ],
  brutto: saldo,
  positionen: null,
  abrechnung: { aufwand: "346.80", zahlungen: [zahlungen], saldo },
  kategorie: "sonstiges",
  hinweis: null,
});

const felder = {
  ...{ supplierName: "Beispiel Wasserwerke", supplierUstId: "", supplierContactId: null, invoiceNumber: "WA-2026-4711", note: "" },
  ...{ documentDate: "2026-09-30", dueDate: "", serviceFrom: "", serviceTo: "", currency: "EUR", reverseCharge: null },
  ...{ payment: "bank", vorsteuerAnteil: "", erstattetBezahltes: false, teilleistungen13b: false, confirmedRate: null },
  ...{ exchangeRate: "", exchangeRateGeladen: null, exchangeRateDate: "", assetMethod: "linear" },
} as unknown as DocumentFields;

const data = { document: { vorsteuerAbzug: true }, privatanteilAmBeleg: false, kleinunternehmer: false, ohneVorsteuerabzug: false } as unknown as Detail;

/** Der Eingabestand des Formulars, wie ihn der Beleg nach der Auslesung öffnet */
function maske(zahlungen: string, saldo: string) {
  const auslesung = toFields(antwort(zahlungen, saldo));
  const positionen = positionenAusDetail(
    auslesung.amounts.map((a) => ({
      category: "sonstiges" as const,
      ownAccountId: null,
      description: "",
      taxRate: a.taxRate,
      net: a.net,
      tax: a.tax,
      originalNet: null,
    })),
    [],
    false,
    "brutto",
  );
  // So füllt der Beleg das Feld „Gesamt laut Beleg" (-beleg-felder.ts): der gespeicherte Wert, ohne Einheit
  const gesamt = auslesung.statedGross === null || auslesung.statedGross === undefined ? "" : formatDecimal(auslesung.statedGross);
  const zeilen = {
    positionen,
    steuerLautBeleg: {},
    zusatzSaetze: [],
    verworfeneSaetze: [],
    vorsteuerAnteile: {},
    gesamt,
  } as unknown as DocumentRows;
  const figures = documentFigures(felder, zeilen, data, false);
  return { rest: figures.rest, fehler: documentFieldErrors(felder, zeilen, figures), positionen };
}

/** Kein Feld hält das Buchen an: das ist „ohne Handeingriff buchbar" */
function blockiert(m: ReturnType<typeof maske>) {
  return [...NUR_BEIM_BUCHEN(m.positionen), ...Object.keys(m.fehler)].filter((key, i, alle) => alle.indexOf(key) === i).filter((key) => m.fehler[key]);
}

describe("Abrechnung in der Maske: Kosten in den Positionen, Differenz als Betrag (#3062)", () => {
  it("ein Guthaben ist ohne Handeingriff buchbar", () => {
    // Aufwand 346,80 € minus Zahlungen 380,00 € = Guthaben 33,20 €
    const m = maske("380.00", "33.20");
    expect(m.rest).toBe(0);
    expect(m.fehler.rest).toBeNull();
    expect(blockiert(m)).toEqual([]);
  });

  it("eine Nachzahlung ebenso: gleiche Bauart, gleiches Verhalten", () => {
    // Aufwand 346,80 € minus Zahlungen 300,00 € = Nachzahlung 46,80 €
    const m = maske("300.00", "46.80");
    expect(m.rest).toBe(0);
    expect(m.fehler.rest).toBeNull();
    expect(blockiert(m)).toEqual([]);
  });

  it("trägt jemand die Kosten als Positionen ein, nennt die Meldung beide Zahlen statt nur „zu viel verteilt“", () => {
    // Der Stand aus dem Abnahmelauf: die Kostensumme als Positionen, der Saldo als Gesamt laut Beleg. Das bleibt ein
    // Fehler (sonst zählten die Abschläge doppelt), aber die Meldung sagt jetzt, worauf sie sich bezieht.
    const positionen = positionenAusDetail(
      [
        { category: "sonstiges" as const, ownAccountId: null, description: "", taxRate: 700, net: 24_000, tax: 1_680, originalNet: null },
        { category: "sonstiges" as const, ownAccountId: null, description: "", taxRate: 0, net: 9_000, tax: 0, originalNet: null },
      ],
      [],
      false,
      "brutto",
    );
    const zeilen = {
      positionen,
      steuerLautBeleg: {},
      zusatzSaetze: [],
      verworfeneSaetze: [],
      vorsteuerAnteile: {},
      gesamt: "33,20",
    } as unknown as DocumentRows;
    const fehler = documentFieldErrors(felder, zeilen, documentFigures(felder, zeilen, data, false));
    expect(fehler.rest).toMatch(/313,60\s€ zu viel verteilt: die Positionen ergeben 346,80\s€, das Gesamt laut Beleg 33,20\s€/);
  });
});
