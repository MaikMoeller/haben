import { describe, expect, it } from "vitest";
import { advanceVouchers } from "./lexware-abschlag.ts";
import { creditedInvoices, type OffsetRow } from "./lexware-verrechnung.ts";

/* Nur eine Gutschrift verrechnet: Auch eine Rechnung kann sich auf den Abschlag beziehen (#4638). Alle Daten erfunden. */
const row = (lexofficeId: string, gross: number, extra: Partial<OffsetRow & { type: string; status: string }> = {}) => ({
  source: "lexoffice" as const,
  lexofficeId,
  type: "invoice",
  status: "open",
  net: gross,
  tax: 0,
  gross,
  taxes: [{ rate: 0, net: gross, tax: 0 }],
  payment: null,
  relatedVouchers: null,
  ...extra,
});
const abschlag = row("abschlag", 107000, {
  payment: { status: "balanced", openAmount: 0, paidDate: "2024-04-02", items: [{ type: "partPaymentCreditNote", date: "2024-04-02", amount: 107000 }] },
});
const abschlagRow = { ...abschlag, type: "downpaymentinvoice", status: "paid" };
const bezug = { relatedVouchers: [{ id: "abschlag", voucherType: "downpaymentinvoice" }] };

describe("Verrechnung mit einer Gutschrift aus Lexware Office", () => {
  it("nimmt keine Rechnung in gleicher Höhe, die sich auf den Abschlag bezieht", () => {
    const rows = [abschlagRow, row("folge", 107000, bezug)];
    expect(creditedInvoices(rows).size).toBe(0);
    expect(advanceVouchers(rows).has("folge")).toBe(false);
  });

  it("findet die Gutschrift auch neben einer solchen Rechnung", () => {
    const rows = [abschlagRow, row("folge", 107000, bezug), row("gutschrift", -107000, { ...bezug, type: "creditnote" })];
    expect(creditedInvoices(rows).get("abschlag")?.shares).toEqual([{ rate: 0, base: 107000, tax: -0 }]);
    expect([...advanceVouchers(rows)].sort()).toEqual(["abschlag", "gutschrift"]);
  });
});
