import { advanceBalancePlan, documentSplitPosting, invoicePosting, totalsFromTaxes, type PostingLine } from "@haben/core";
import { splitEntry } from "@haben/import";
import { describe, expect, it } from "vitest";
import { datevZeilen } from "./datev-kostenstellen.ts";

/*
 * Review Stufe 2a-1 (#484): Der DATEV-Stapel soll bytegleich bleiben, als hätte die Steuer keine KOST1. Erwartet ist jeweils
 * der Stapel aus der Buchung, deren Steuerzeile je Satz eine einzige Zeile ohne KOST ist (Stand upstream/main).
 */

const saetze = (lines: PostingLine[]) =>
  splitEntry({ date: "2026-10-15", description: "Review", voucher: "", locked: false, lines: datevZeilen("SKR03", lines) }, "SKR03").map(
    ({ account, contraAccount, amount, kost1 }) => [account, contraAccount, amount, kost1],
  );

describe("DATEV bytegleich bei gegenläufigen KOST1-Anteilen einer Steuer", () => {
  it("Rechnung mit Position A, Position ohne KOST und negativer Position B (19 %): derselbe Stapel wie mit einer Steuerzeile", () => {
    const totals = totalsFromTaxes([{ rate: 1900, base: 12_000, tax: 2_280 }]);
    const positionen = [
      { taxRate: 1900 as const, net: 10_000, kost1: "A" },
      { taxRate: 1900 as const, net: 5_000 },
      { taxRate: 1900 as const, net: -3_000, kost1: "B" },
    ];
    const mit = invoicePosting(totals, "SKR03", "soll", "regulaer", false, positionen);
    // Wie upstream/main: Erlöse je KOST, die Umsatzsteuer eine Zeile ohne KOST
    const vorher: PostingLine[] = [...mit.filter((l) => l.account !== "1776"), { account: "1776", debit: 0, credit: 2_280, taxCode: "USt19" }];
    expect(saetze(mit)).toEqual(saetze(vorher));
  });

  it("aufgeteilter Beleg mit Gutschriftzeile auf eigener KOST1: derselbe Stapel wie mit einer Vorsteuerzeile", () => {
    const totals = totalsFromTaxes([{ rate: 1900, base: 12_000, tax: 2_280 }]);
    const zeilen = [
      { category: "kfzBetrieb" as const, taxRate: 1900 as const, net: 10_000, tax: 1_900, kost1: "A" },
      { category: "kfzBetrieb" as const, taxRate: 1900 as const, net: 5_000, tax: 950 },
      { category: "kfzBetrieb" as const, taxRate: 1900 as const, net: -3_000, tax: -570, kost1: "B" },
    ];
    const mit = documentSplitPosting(totals, zeilen as never, "SKR03", "einzelunternehmen", "bank");
    const vorher: PostingLine[] = [...mit.filter((l) => l.account !== "1576"), { account: "1576", debit: 2_280, credit: 0, taxCode: "VSt19" }];
    expect(saetze(mit)).toEqual(saetze(vorher));
  });
});

describe("Erlösabgrenzung (Bilanz, advanceBalancePlan) mit Kostenstellen an den Positionen", () => {
  it("die Buchung am Tag der Leistung bewegt „Umsatzsteuer nicht fällig“ nicht und hat keinen DATEV-Satz Konto an dasselbe Konto", () => {
    const total = [{ rate: 1900 as const, base: 10_000, tax: 1_900 }];
    const plan = advanceBalancePlan(
      total,
      [
        { date: "2026-12-01", paid: total },
        { date: "2027-01-15", performance: 1 },
      ],
      "SKR03",
      "regulaer",
      false,
      [
        { taxRate: 1900, net: 6_000, kost1: "A" },
        { taxRate: 1900, net: 4_000, kost1: "B" },
      ],
    );
    const leistung = plan.find((change) => change.date === "2027-01-15")!;
    // Die Steuer ist schon mit der Zahlung voll auf 1766 (Stand vor 2a-1: keine 1766-Zeile in dieser Buchung)
    expect(leistung.lines.filter((l) => l.account === "1766")).toEqual([]);
    expect(saetze(leistung.lines).filter(([konto, gegenkonto]) => konto === gegenkonto)).toEqual([]);
  });
});
