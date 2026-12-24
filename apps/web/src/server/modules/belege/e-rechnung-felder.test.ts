import type { IncomingInvoice } from "@haben/dokumente";
import { describe, expect, it } from "vitest";
import { fieldsFromEInvoice } from "./e-rechnung-felder.ts";

/*
 * Eine E-Rechnung mit eigenem Steuersatz (#696), etwa 7,8 % eines Land- oder Forstwirts (§ 24 UStG): Haben übernimmt die
 * Zeile mit ihrem Satz, statt sie zu verwerfen, und bittet um die Bestätigung; bestätigt wird nie von selbst.
 */

function rechnung(taxes: { rate: number; base: number; tax: number }[]): IncomingInvoice {
  const net = taxes.reduce((s, t) => s + t.base, 0);
  const tax = taxes.reduce((s, t) => s + t.tax, 0);
  return {
    syntax: "cii",
    typeCode: "380",
    isCreditNote: false,
    number: "2026/118",
    issueDate: "2026-09-15",
    currency: "EUR",
    seller: { name: "Hofladen Kramer" },
    taxes: taxes.map((t) => ({ ...t, category: "S" })),
    net,
    tax,
    gross: net + tax,
    duePayable: net + tax,
    lines: [],
  } as IncomingInvoice;
}

describe("E-Rechnung mit eigenem Satz (#696)", () => {
  it("übernimmt 7,8 % mit Betrag und bittet um die Bestätigung § 24", () => {
    const fields = fieldsFromEInvoice(
      rechnung([
        { rate: 1900, base: 10_000, tax: 1_900 },
        { rate: 780, base: 25_000, tax: 1_950 },
      ]),
    );
    expect(fields.amounts).toEqual([
      { taxRate: 1900, net: 10_000, tax: 1_900 },
      { taxRate: 780, net: 25_000, tax: 1_950 },
    ]);
    expect(fields.warnings).toEqual([
      "7,8 %: Vorsteuer gibt es nur, wenn das der Durchschnittssatz eines Land- oder Forstwirts ist (§\u00a024 UStG); dann setz den Haken unter den Positionen. Ausländische Umsatzsteuer, etwa aus Österreich, ist keine Vorsteuer: Stell „Beträge“ auf „Brutto“, wähle den Satz 0 % und entferne in den Summen die Zeile zu 7,8 %",
    ]);
  });

  it("in Fremdwährung bittet der Hinweis nicht um eine Bestätigung, die das Buchen ablehnt (#2805)", () => {
    const fields = fieldsFromEInvoice({ ...rechnung([{ rate: 810, base: 10_000, tax: 810 }]), currency: "CHF" });
    expect(fields.warnings[0]).toBe(
      "8,1\u00a0%: Ausländische Umsatzsteuer ist keine Vorsteuer. Stell „Beträge“ auf „Brutto“, wähle den Satz 0 % und entferne in den Summen die Zeile zu 8,1\u00a0%",
    );
    const zuHoch = fieldsFromEInvoice({ ...rechnung([{ rate: 2700, base: 10_000, tax: 2_700 }]), currency: "HUF" });
    expect(zuHoch.warnings[0]).toContain("netto 100,00 HUF, Steuer 27,00 HUF");
  });

  it("16 % aus dem 2. Halbjahr 2020 ist eine Vorgabe, ohne Hinweis auf § 24", () => {
    const fields = fieldsFromEInvoice({ ...rechnung([{ rate: 1600, base: 10_000, tax: 1_600 }]), issueDate: "2020-11-10" });
    expect(fields.amounts).toEqual([{ taxRate: 1600, net: 10_000, tax: 1_600 }]);
    expect(fields.warnings).toEqual([]);
  });

  it("verwirft nur, was über 25 % liegt", () => {
    const fields = fieldsFromEInvoice(rechnung([{ rate: 2700, base: 10_000, tax: 2_700 }]));
    expect(fields.amounts).toEqual([]);
    expect(fields.warnings).toEqual([
      "Steuersatz 27\u00a0% wird nicht unterstützt: netto 100,00\u00a0€, Steuer 27,00\u00a0€. Ausländische Umsatzsteuer ist keine Vorsteuer: Ergänze die Position mit dem Bruttobetrag zu 0 %",
    ]);
  });
});
