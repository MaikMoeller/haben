import { describe, expect, it } from "vitest";
import { postenOf } from "./hgb.ts";
import { computeInvoice, type InvoiceTotals, totalsFromTaxes } from "./invoice.ts";
import { kautionBefund, kautionProblem } from "./kaution.ts";
import { ACCOUNT_NAMES, ACCOUNTS, invoicePaymentPosting, invoicePosting, invoiceWriteOffPosting, paidTaxShares } from "./posting.ts";
import { documentAllowances } from "./rabatt.ts";
import { recordedTaxShares, settlementTaxShares, type TaxShare } from "./steueranteile.ts";

/*
 * Kaution als Position einer Rechnung (#1664): eine Verbindlichkeit, kein Entgelt (§ 10 Abs. 1 UStG) und kein Erlös.
 * Beispiel aus dem Issue: Miete 100 € zuzüglich 19 % und 200 € Kaution, zusammen 319 €.
 */

const miete = { quantity: 1000, unitPrice: 100_00, taxRate: 1900 };
const kaution = { quantity: 1000, unitPrice: 200_00, taxRate: 0, kaution: true };
const totals: InvoiceTotals = { net: 100_00, tax: 19_00, gross: 319_00, kaution: 200_00, taxes: [{ rate: 1900, base: 100_00, tax: 19_00 }] };
const summe = (lines: { debit: number; credit: number }[]) => lines.reduce((s, l) => s + l.debit - l.credit, 0);

describe("Summen mit Kaution", () => {
  it("zählt nur zum Gesamtbetrag, nicht zu Netto und Steuerzeilen", () => {
    expect(computeInvoice([miete, kaution])).toMatchObject({ totals, lineNets: [100_00, 200_00], lineAmounts: [100_00, 200_00] });
  });

  it("behält die Reihenfolge der Positionen und steht bei Bruttopreisen unverändert da", () => {
    const brutto = computeInvoice([kaution, { ...miete, unitPrice: 119_00 }], "brutto");
    expect(brutto.lineNets).toEqual([200_00, 100_00]);
    expect(brutto.lineAmounts).toEqual([200_00, 119_00]);
    expect(brutto.totals).toEqual(totals);
  });

  it("bleibt neben einer Leistung zu 0 % außerhalb der Steuerzeile", () => {
    const ergebnis = computeInvoice([{ ...miete, taxRate: 0 }, kaution]).totals;
    expect(ergebnis).toEqual({ net: 100_00, tax: 0, gross: 300_00, kaution: 200_00, taxes: [{ rate: 0, base: 100_00, tax: 0 }] });
  });

  it("nimmt am Gesamtrabatt nicht teil, auch nicht neben einer Leistung zu 0 %", () => {
    for (const discount of [{ kind: "prozent", value: 1000 } as const, { kind: "betrag", value: 10_00 } as const]) {
      const lines = [{ ...miete, taxRate: 0 }, kaution];
      const { totals: mitRabatt, lineNets } = computeInvoice(lines, "netto", discount);
      expect(mitRabatt).toMatchObject({ net: 90_00, gross: 290_00, kaution: 200_00 });
      const gespeichert = lines.map((line, i) => ({ ...line, net: lineNets[i]! }));
      expect(documentAllowances(gespeichert, mitRabatt, "netto")).toEqual([{ rate: 0, basis: 100_00, amount: 10_00, net: 10_00 }]);
    }
  });

  it("ohne Kaution fehlt das Feld", () => {
    expect(computeInvoice([miete]).totals).not.toHaveProperty("kaution");
    expect(totalsFromTaxes(totals.taxes)).not.toHaveProperty("kaution");
  });

  it("aus gespeicherten Beträgen, beim Storno negativ", () => {
    expect(totalsFromTaxes(totals.taxes, 200_00)).toEqual(totals);
    expect(totalsFromTaxes([{ rate: 1900, base: -100_00, tax: -19_00 }], -200_00)).toMatchObject({ net: -100_00, gross: -319_00, kaution: -200_00 });
  });
});

describe("Buchung der Kaution", () => {
  it.each([
    ["SKR03", "ist", "1400", "8400", "1766", "1732"],
    ["SKR03", "soll", "1400", "8400", "1776", "1732"],
    ["SKR04", "ist", "1200", "4400", "3816", "3550"],
    ["SKR04", "soll", "1200", "4400", "3806", "3550"],
  ] as const)("%s, %s: Forderung an Erlös, Umsatzsteuer und erhaltene Kautionen", (kr, versteuerung, forderung, erloes, steuer, konto) => {
    const lines = invoicePosting(totals, kr, versteuerung);
    expect(lines).toEqual([
      { account: forderung, debit: 319_00, credit: 0, taxCode: null },
      { account: erloes, debit: 0, credit: 100_00, taxCode: "USt19" },
      { account: steuer, debit: 0, credit: 19_00, taxCode: "USt19" },
      { account: konto, debit: 0, credit: 200_00, taxCode: null },
    ]);
    expect(ACCOUNT_NAMES[kr][konto]).toBe("Erhaltene Kautionen");
    expect(postenOf(kr, konto)).toBe("passiva.C");
  });

  it("Kleinunternehmer: die Kaution trägt den Schlüssel der Leistung nicht", () => {
    const lines = invoicePosting(totalsFromTaxes([{ rate: 0, base: 100_00, tax: 0 }], 200_00), "SKR03", "ist", "kleinunternehmer");
    expect(lines.find((l) => l.account === "1732")).toEqual({ account: "1732", debit: 0, credit: 200_00, taxCode: null });
    expect(summe(lines)).toBe(0);
  });

  it("das Storno nimmt die Verbindlichkeit zurück", () => {
    const lines = invoicePosting(totalsFromTaxes([{ rate: 1900, base: -100_00, tax: -19_00 }], -200_00), "SKR04", "soll");
    expect(lines.find((l) => l.account === ACCOUNTS.SKR04.erhalteneKautionen)).toMatchObject({ debit: 200_00, credit: 0 });
    expect(summe(lines)).toBe(0);
  });
});

describe("Zahlungen auf eine Rechnung mit Kaution", () => {
  it("die volle Zahlung enthält nur das Entgelt als Steueranteil", () => {
    expect(paidTaxShares(totals, 319_00)).toEqual([{ rate: 1900, base: 100_00, tax: 19_00 }]);
    const lines = invoicePaymentPosting(totals, 319_00, "SKR03", "ist");
    expect(lines.filter((l) => l.account === "1200" || l.account === "1400").map((l) => l.debit - l.credit)).toEqual([319_00, -319_00]);
    expect(lines.find((l) => l.account === "1776")).toMatchObject({ credit: 19_00, basis: 100_00 });
  });

  it("Teilzahlungen verteilen sich anteilig und ergeben zusammen genau das Entgelt", () => {
    const erfasst: TaxShare[] = [];
    for (const [davor, betrag] of [
      [0, 106_33],
      [106_33, 106_33],
      [212_66, 106_34],
    ] as const) {
      const anteil = settlementTaxShares(totals, davor, erfasst, betrag);
      // Gespeichert gilt der Anteil weiter, auch wenn er mit der Kaution einen Rundungscent teilt
      expect(recordedTaxShares(totals, betrag, anteil)).toBe(anteil);
      erfasst.push(...anteil);
    }
    expect(erfasst[0]!.base + erfasst[0]!.tax).toBeLessThan(40_00);
    expect([erfasst.reduce((s, a) => s + a.base, 0), erfasst.reduce((s, a) => s + a.tax, 0)]).toEqual([100_00, 19_00]);
  });

  it("verwirft einen gespeicherten Anteil, der die Kaution als Entgelt zählt", () => {
    expect(recordedTaxShares(totals, 319_00, [{ rate: 1900, base: 268_07, tax: 50_93 }])).toEqual([{ rate: 1900, base: 100_00, tax: 19_00 }]);
  });

  it("ein Forderungsausfall löst den Anteil der nie gezahlten Kaution auf", () => {
    const lines = invoiceWriteOffPosting("forderungsausfall", totals, 319_00, "SKR03", "soll");
    expect(lines).toEqual([
      { account: "1400", debit: 0, credit: 319_00, taxCode: null },
      { account: ACCOUNTS.SKR03.forderungsverluste, debit: 100_00, credit: 0, taxCode: "USt19" },
      { account: "1776", debit: 19_00, credit: 0, taxCode: "USt19" },
      { account: "1732", debit: 200_00, credit: 0, taxCode: null },
    ]);
  });
});

describe("Was mit einer Kaution noch nicht geht", () => {
  const beleg = { lines: [miete, kaution], taxTreatment: "regulaer", currency: "EUR", variant: null, skonto: [] } as const;

  it("lässt die normale Rechnung in Euro zu, auch steuerfrei und als Kleinunternehmer", () => {
    expect(kautionProblem(beleg)).toBeNull();
    expect(kautionProblem({ ...beleg, taxTreatment: "steuerfrei" })).toBeNull();
    expect(kautionProblem({ ...beleg, taxTreatment: "kleinunternehmer" })).toBeNull();
  });

  it.each([
    [{ variant: "abschlag" }, "Abschlags- und Schlussrechnungen"],
    [{ currency: "USD" }, "nur in Euro"],
    [{ taxTreatment: "reverse_charge" }, "Umsatzsteuer"],
    [{ taxTreatment: "drittland" }, "Umsatzsteuer"],
    [{ skonto: [{ days: 7, percent: 200 }] }, "Skonto"],
    [{ lines: [miete, { ...kaution, unitPrice: -200_00 }] }, "größer als 0"],
    [{ lines: [miete, { ...kaution, discount: { kind: "prozent", value: 1000 } }] }, "Rabatt"],
    [{ lines: [miete, { ...kaution, taxRate: 1900 }] }, "Steuersatz ist 0"],
    [{ lines: [miete, { ...kaution, arbeitskosten: true }] }, "Arbeitskosten"],
  ] as const)("lehnt %o ab", (abweichung, text) => {
    expect(kautionProblem({ ...beleg, ...abweichung })).toContain(text);
  });

  it.each([
    [{ currency: "USD" }, "currency"],
    [{ taxTreatment: "reverse_charge" }, "tax"],
    [{ skonto: [{ days: 7, percent: 200 }] }, "skonto"],
    [{ variant: "schluss" }, "position"],
    [{ lines: [miete, { ...kaution, unitPrice: 0 }] }, "position"],
  ] as const)("nennt zu %o das Feld, an dem es zu ändern ist", (abweichung, feld) => {
    expect(kautionBefund({ ...beleg, ...abweichung })?.feld).toBe(feld);
  });

  it("prüft ohne Kaution nichts", () => {
    expect(kautionProblem({ ...beleg, lines: [miete], currency: "USD", variant: "schluss" })).toBeNull();
  });
});
