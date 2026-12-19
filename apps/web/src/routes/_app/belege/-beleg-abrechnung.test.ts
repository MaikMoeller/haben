import { formatDecimal } from "@haben/core";
import { describe, expect, it } from "vitest";
import { type Extraction, toFields } from "../../../server/modules/belege/extraction-schema.ts";
import { abrechnungProben } from "./-beleg-abgleich.ts";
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

/**
 * Eine gebuchte Abrechnung (#3370): Die Positionen sind die Kosten des Zeitraums, `amounts` trägt wie in
 * `document_amounts` die Differenz (den Saldo) je Satz. `abrechnung` ist der Merker am Beleg, `null` für einen
 * gewöhnlichen Beleg. Alle Beträge sind erfunden.
 */
function gebucht(opts: {
  positionen: readonly { net: number; taxRate: number }[];
  amounts: readonly { taxRate: number; net: number; tax: number }[];
  abrechnung: { kostensumme: number; saldo: number | null; betrag: number } | null;
  gesamt: string;
  reverseCharge?: string | null;
}) {
  const zeilen = {
    basis: "netto" as const,
    positionen: positionenAusDetail(
      opts.positionen.map((p) => ({
        category: "sonstiges" as const,
        ownAccountId: null,
        description: "",
        taxRate: p.taxRate,
        net: p.net,
        tax: 0,
        originalNet: null,
      })),
      [],
      false,
      "netto",
    ),
    steuerLautBeleg: {},
    zusatzSaetze: [],
    verworfeneSaetze: [],
    vorsteuerAnteile: {},
    gesamt: opts.gesamt,
  } as unknown as DocumentRows;
  const detail = {
    document: { vorsteuerAbzug: true, currency: "EUR", abrechnung: opts.abrechnung },
    amounts: opts.amounts,
    privatanteilAmBeleg: false,
    kleinunternehmer: false,
    ohneVorsteuerabzug: false,
  } as unknown as Detail;
  const figures = documentFigures({ ...felder, reverseCharge: opts.reverseCharge ?? null } as DocumentFields, zeilen, detail, true);
  return { figures, zeilen, detail };
}

describe("Gebuchte Abrechnung mit USt: Kostenprobe aus den Positionen (#3370)", () => {
  it("die Saldo-USt in `amounts` verdirbt die Kostenprobe nicht: Kosten und Betrag stimmen", () => {
    // Schlussrechnung: Kosten 200,00 € netto + 38,00 € USt = 238,00 €; Zahlungen 100,00 €, Saldo 138,00 € (Nachzahlung).
    // Gebucht stehen in `document_amounts` die Saldo-Beträge: 115,97 € netto + 22,03 € USt zu 19 %.
    const { figures } = gebucht({
      positionen: [{ net: 20_000, taxRate: 1900 }],
      amounts: [{ taxRate: 1900, net: 11_597, tax: 2_203 }],
      abrechnung: { kostensumme: 23_800, saldo: 13_800, betrag: 13_800 },
      gesamt: "138,00",
    });
    // Die gebuchte Steueranzeige je Satz und `gross` bleiben wie heute: die Steuer aus dem Saldo
    expect(figures.saetze).toEqual([{ taxRate: 1900, net: 20_000, tax: 2_203, berechnet: 2_203 }]);
    expect(figures.gross).toBe(22_203);
    // Die Kostenprobe zählt die Positionen: 200,00 € + 38,00 € = 238,00 € wie die Kostensumme des Belegs
    expect(figures.rest).toBe(0);
    expect(figures.restBetrag).toBe(0);
    expect(figures.belegBetrag).toBe(13_800);
    expect(abrechnungProben(figures)).toEqual({ kosten: "stimmt", betrag: "stimmt" });
  });

  it("eine Gutschrift (negativer Saldo) bleibt grün", () => {
    // Dieselben Kosten 238,00 €, Zahlungen 295,00 € → Guthaben −57,00 €; Saldo-Beträge: −47,90 € netto, −9,10 € USt
    const { figures } = gebucht({
      positionen: [{ net: 20_000, taxRate: 1900 }],
      amounts: [{ taxRate: 1900, net: -4_790, tax: -910 }],
      abrechnung: { kostensumme: 23_800, saldo: -5_700, betrag: -5_700 },
      gesamt: "-57,00",
    });
    expect(figures.gross).toBe(19_090);
    expect(figures.rest).toBe(0);
    expect(figures.restBetrag).toBe(0);
    expect(abrechnungProben(figures)).toEqual({ kosten: "stimmt", betrag: "stimmt" });
  });

  it("eine Abrechnung mit 0 % bleibt unverändert grün", () => {
    // Kosten 300,00 € zu 0 %, Zahlungen 120,00 €, Saldo 180,00 €; in `amounts` steht dieselbe Steuer von 0,00 €
    const { figures } = gebucht({
      positionen: [{ net: 30_000, taxRate: 0 }],
      amounts: [{ taxRate: 0, net: 18_000, tax: 0 }],
      abrechnung: { kostensumme: 30_000, saldo: 18_000, betrag: 18_000 },
      gesamt: "180,00",
    });
    expect(figures.gross).toBe(30_000);
    expect(figures.rest).toBe(0);
    expect(figures.restBetrag).toBe(0);
    expect(abrechnungProben(figures)).toEqual({ kosten: "stimmt", betrag: "stimmt" });
  });

  it("§ 13b: die Kostenprobe zählt netto, ohne die Steuer aus dem Saldo", () => {
    // § 13b: Die Steuer schuldet der Empfänger; die Kosten des Zeitraums sind das Netto (200,00 €), die 38,00 € USt
    // stehen nicht im Betrag. Die Saldo-Beträge in `amounts` tragen 19,00 € USt auf 100,00 € netto.
    const { figures } = gebucht({
      positionen: [{ net: 20_000, taxRate: 1900 }],
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      abrechnung: { kostensumme: 20_000, saldo: 10_000, betrag: 10_000 },
      gesamt: "100,00",
      reverseCharge: "13b",
    });
    expect(figures.gross).toBe(20_000);
    expect(figures.rest).toBe(0);
    expect(figures.restBetrag).toBe(0);
    expect(abrechnungProben(figures)).toEqual({ kosten: "stimmt", betrag: "stimmt" });
  });

  it("ohne Abrechnung bleiben die Proben leer und die gebuchte Steuer gilt wie bisher", () => {
    // Gewöhnlicher gebuchter Beleg: gebucht sind 37,00 € USt statt der gerechneten 38,00 € (festgeschrieben)
    const { figures } = gebucht({
      positionen: [{ net: 20_000, taxRate: 1900 }],
      amounts: [{ taxRate: 1900, net: 20_000, tax: 3_700 }],
      abrechnung: null,
      gesamt: "238,00",
    });
    expect(figures.abrechnung).toBeNull();
    expect(figures.gross).toBe(23_700);
    expect(figures.rest).toBe(100);
    expect(figures.restBetrag).toBeNull();
    expect(abrechnungProben(figures)).toBeNull();
  });
});
