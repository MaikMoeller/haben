import { describe, expect, it } from "vitest";
import { buchungsbetrag } from "./buchungsbetrag.ts";
import { documentPosting } from "./document-posting.ts";
import { computeInvoiceTotals } from "./invoice.ts";
import { invoicePaymentPosting } from "./ist-zahlung.ts";
import { invoicePosting, type PostingLine } from "./posting.ts";

// Rechnung über 1.450,00 € netto, 275,50 € Umsatzsteuer, 1.725,50 € brutto
const totals = computeInvoiceTotals([{ quantity: 1000, unitPrice: 145_000, taxRate: 1900 }]);
/** Von Hand geschriebene Zeilen tragen keinen Steuerschlüssel */
const betrag = (kontenrahmen: "SKR03" | "SKR04", lines: readonly (Pick<PostingLine, "account" | "debit" | "credit"> & Partial<PostingLine>)[]) =>
  buchungsbetrag(
    kontenrahmen,
    lines.map((l) => ({ ...l, taxCode: l.taxCode ?? null })),
  );
const gegenbuchung = (lines: PostingLine[]) => lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));

describe("buchungsbetrag", () => {
  it.each([
    ["SKR03", "ist"],
    ["SKR04", "ist"],
    ["SKR03", "soll"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: Rechnung und Zahlung zeigen den Rechnungsbetrag, auch in der Gegenbuchung", (kontenrahmen, versteuerung) => {
    for (const lines of [invoicePosting(totals, kontenrahmen, versteuerung), invoicePaymentPosting(totals, totals.gross, kontenrahmen, versteuerung)]) {
      expect(betrag(kontenrahmen, lines)).toBe(172_550);
      expect(betrag(kontenrahmen, gegenbuchung(lines))).toBe(172_550);
    }
  });

  // 1.000 € netto, 190 € selbst geschuldete Steuer: gezahlt wird netto, gleich wie viel davon als Vorsteuer abziehbar ist
  it.each(["SKR03", "SKR04"] as const)("%s: § 13b und Erwerb zeigen den gezahlten Betrag, auch ohne vollen Vorsteuerabzug", (kontenrahmen) => {
    const netto = computeInvoiceTotals([{ quantity: 1000, unitPrice: 100_000, taxRate: 1900 }]);
    const beleg = { ...netto, gross: netto.net };
    for (const art of ["eu", "ig_erwerb"] as const)
      for (const [abzug, privat] of [
        [true, 0],
        [5000, 0],
        [false, 0],
        [true, 20],
      ] as const) {
        const lines = documentPosting(beleg, "software", kontenrahmen, "einzelunternehmen", "bank", abzug, undefined, privat, art);
        expect(betrag(kontenrahmen, lines), `${art}, Abzug ${abzug}, privat ${privat} %`).toBe(100_000);
        expect(betrag(kontenrahmen, gegenbuchung(lines))).toBe(100_000);
      }
  });

  it("nimmt bei Ist nur dieselbe Steuer heraus, die von „nicht fällig“ auf fällig geht, je Satz", () => {
    // 1.000 € zu 19 % und −200 € zu 7 %: 976 € brutto
    const gemischt = computeInvoiceTotals([
      { quantity: 1000, unitPrice: 100_000, taxRate: 1900 },
      { quantity: 1000, unitPrice: -20_000, taxRate: 700 },
    ]);
    expect(betrag("SKR03", invoicePaymentPosting(gemischt, gemischt.gross, "SKR03", "ist"))).toBe(97_600);
  });

  it.each([
    ["SKR03", { bank: "1200", vorsteuer: "1576", ust: "1776", kapital: "0800", vorauszahlung: "1789" }],
    ["SKR04", { bank: "1800", vorsteuer: "1406", ust: "3806", kapital: "2900", vorauszahlung: "3840" }],
  ] as const)("%s: Eröffnung und Abschluss mit Steuerkonten auf beiden Seiten zählen voll", (kontenrahmen, k) => {
    const soll = (account: string, debit: number) => ({ account, debit, credit: 0 });
    const haben = (account: string, credit: number) => ({ account, debit: 0, credit });
    const eroeffnung = [soll(k.bank, 1_000_000), soll(k.vorsteuer, 50_000), haben(k.ust, 80_000), haben(k.kapital, 970_000)];
    expect(betrag(kontenrahmen, eroeffnung)).toBe(1_050_000);
    const abschluss = [soll(k.ust, 190_000), haben(k.vorsteuer, 40_000), haben(k.vorauszahlung, 150_000)];
    expect(betrag(kontenrahmen, abschluss)).toBe(190_000);
  });

  it("zählt eine Umbuchung nur zwischen Steuerkonten voll", () => {
    const umbuchung = [
      { account: "1576", debit: 1_900, credit: 0 },
      { account: "1548", debit: 0, credit: 1_900 },
    ];
    expect(betrag("SKR03", umbuchung)).toBe(1_900);
  });

  it("zählt eine Meldebuchung ohne Betrag als 0", () => {
    expect(betrag("SKR04", [{ account: "1200", debit: 0, credit: 0 }])).toBe(0);
  });
});
