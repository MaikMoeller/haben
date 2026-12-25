import { describe, expect, it } from "vitest";
import { computeInvoiceTotals, totalsFromTaxes } from "./invoice.ts";
import {
  erfasstVorAusbuchung,
  mitAllenSaetzen,
  ohneSteueranteile,
  paidTaxShares,
  recordedTaxShares,
  settlementTaxShares,
  type TaxShare,
} from "./steueranteile.ts";

const position = (netto: number, satz: number) => ({ quantity: 1000, unitPrice: netto, taxRate: satz });
const summe = (shares: readonly TaxShare[], rate: number) =>
  shares.filter((s) => s.rate === rate).reduce((s, r) => ({ base: s.base + r.base, tax: s.tax + r.tax }), { base: 0, tax: 0 });

/*
 * Eine Rechnungskorrektur berichtigt den Steuersatz einer Position (#3862): 1.000,00 € und 100,00 € netto zu 19 %, die zweite
 * Position gilt richtig zu 7 %. Die Korrektur nimmt sie zu 19 % zurück und setzt sie zu 7 % neu an (zusammen −12,00 €).
 */
describe("ohneSteueranteile mit einem Satz, den erst die Korrektur einführt (#3862)", () => {
  const rechnung = computeInvoiceTotals([position(100_000, 1900), position(10_000, 1900)]);
  const korrektur = totalsFromTaxes([
    { rate: 1900, base: -10_000, tax: -1_900 },
    { rate: 700, base: 10_000, tax: 700 },
  ]);

  it("der Rest trägt beide Sätze und zusammen den Betrag nach der Verrechnung", () => {
    const rest = ohneSteueranteile(rechnung, paidTaxShares(korrektur, 1_200));
    expect(rest).toEqual({
      net: 110_000,
      tax: 19_700,
      gross: 129_700,
      taxes: [
        { rate: 1900, base: 100_000, tax: 19_000 },
        { rate: 700, base: 10_000, tax: 700 },
      ],
    });
  });

  it("nur teilweise verrechnet: der Rest trägt den verrechneten Teil des neuen Satzes", () => {
    const rest = ohneSteueranteile(rechnung, paidTaxShares(korrektur, 600));
    expect(rest.gross).toBe(130_900 - 600);
    expect(rest.taxes).toEqual([
      { rate: 1900, base: 105_000, tax: 19_950 },
      { rate: 700, base: 5_000, tax: 350 },
    ]);
  });

  it("zwei Gegenrechnungen mit demselben neuen Satz ergeben eine Zeile", () => {
    const haelfte = paidTaxShares(korrektur, 600);
    expect(ohneSteueranteile(rechnung, [...haelfte, ...haelfte])).toEqual(ohneSteueranteile(rechnung, paidTaxShares(korrektur, 1_200)));
  });

  it("der ganze Betrag geht zum richtigen Satz über: Der alte Satz fällt weg", () => {
    const falsch = computeInvoiceTotals([position(10_000, 1900)]);
    expect(ohneSteueranteile(falsch, paidTaxShares(korrektur, 1_200)).taxes).toEqual([{ rate: 700, base: 10_000, tax: 700 }]);
  });

  it("Teilzahlung vor der Korrektur, Rest danach: zusammen genau der berichtigte Mix", () => {
    const vorher = paidTaxShares(rechnung, 50_000);
    const rest = ohneSteueranteile(rechnung, paidTaxShares(korrektur, 1_200));
    const nachher = settlementTaxShares(rest, 50_000, vorher, 79_700);
    expect(nachher.reduce((s, r) => s + r.base + r.tax, 0)).toBe(79_700);
    expect({ s19: summe([...vorher, ...nachher], 1900), s7: summe([...vorher, ...nachher], 700) }).toEqual({
      s19: { base: 100_000, tax: 19_000 },
      s7: { base: 10_000, tax: 700 },
    });
  });

  describe("gespeicherter Anteil nach einer Verrechnung", () => {
    const falsch = computeInvoiceTotals([position(10_000, 1900)]);
    const rest = ohneSteueranteile(falsch, paidTaxShares(korrektur, 1_200));

    it("gilt auch, wenn er den weggefallenen Satz einer früheren Zahlung zurücknimmt", () => {
      const ausgleich = settlementTaxShares(rest, 5_950, paidTaxShares(falsch, 5_950), 2_000);
      expect(ausgleich).toEqual([
        { rate: 700, base: 7_430, tax: 520 },
        { rate: 1900, base: -5_000, tax: -950 },
      ]);
      expect(recordedTaxShares(falsch, 2_000, ausgleich, [rest])).toEqual(ausgleich);
    });

    it("ein leerer bleibt leer (vor #3862 blieb kein Mix), und der nächste gilt, obwohl er mehr trägt als seinen Betrag", () => {
      expect(recordedTaxShares(falsch, 3_000, [], [rest])).toEqual([]);
      const holtNach = settlementTaxShares(rest, 3_000, [], 3_000);
      expect(recordedTaxShares(falsch, 3_000, holtNach, [rest])).toEqual(holtNach);
      expect(recordedTaxShares(falsch, 3_000, null, [rest])).toEqual(paidTaxShares(rest, 3_000));
    });

    it("gilt nicht mit einem Satz, den kein Stand der Rechnung hat", () => {
      expect(recordedTaxShares(falsch, 2_000, [{ rate: 0, base: 2_000, tax: 0 }], [rest])).toEqual(paidTaxShares(rest, 2_000));
    });

    it("ohne Verrechnung zählt ein leerer nicht (Anzahlungsplan)", () => {
      expect(recordedTaxShares(falsch, 3_000, [])).toEqual(paidTaxShares(falsch, 3_000));
      expect(recordedTaxShares(falsch, 3_000, [], [{ ...falsch }])).toEqual(paidTaxShares(falsch, 3_000));
    });
  });
});

describe("Ausbuchung bei offener Korrektur (#3906)", () => {
  const rechnung = computeInvoiceTotals([position(100_000, 1900), position(10_000, 700)]);
  const nurNoch19 = computeInvoiceTotals([position(100_000, 1900)]);

  it("ergänzt den Satz, den die Korrektur ganz zurücknimmt, mit null: Erst damit gilt der Anteil als gespeichert", () => {
    const berechnet = paidTaxShares(nurNoch19, 1_190);
    const anteile = mitAllenSaetzen(rechnung, berechnet);
    expect(anteile).toEqual([
      { rate: 1900, base: 1_000, tax: 190 },
      { rate: 700, base: 0, tax: 0 },
    ]);
    expect(recordedTaxShares(rechnung, 1_190, anteile)).toEqual(anteile);
    expect(recordedTaxShares(rechnung, 1_190, berechnet)).not.toEqual(berechnet);
  });

  it("lässt Anteile mit allen Sätzen, wie sie sind", () => {
    const anteile = paidTaxShares(rechnung, 1_190);
    expect(mitAllenSaetzen(rechnung, anteile)).toEqual(anteile);
  });

  it("zählt Zahlungen davor mit ihrem Anteil am Rest, Ausbuchungen wie gebucht", () => {
    const zahlung = paidTaxShares(rechnung, 59_500);
    const skonto = paidTaxShares(rechnung, 1_000);
    const davor = erfasstVorAusbuchung(nurNoch19, [
      { amount: 59_500, shares: zahlung, zahlung: true },
      { amount: 1_000, shares: skonto, zahlung: false },
    ]);
    expect(summe(davor, 1900)).toEqual({ base: 50_000 + summe(skonto, 1900).base, tax: 9_500 + summe(skonto, 1900).tax });
    expect(summe(davor, 700)).toEqual(summe(skonto, 700));
  });
});
