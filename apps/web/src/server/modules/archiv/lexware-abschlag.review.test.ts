import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LegacyPayment } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { advanceVouchers } from "./lexware-abschlag.ts";
import { creditedInvoices } from "./lexware-verrechnung.ts";
import { fetchFn, id, KEY, kontoLeeren, listItem, type Obj, paid, sales, state } from "./test-lexware-konto.ts";

/* Befunde aus dem Review zu Abschlagsrechnungen aus Lexware Office (#4638). Alle Daten erfunden, Beträge von Hand gerechnet. */
const tag = (date: string) => `${date}T00:00:00.000+01:00`;
const beleg = (n: number, type: string, status: string, date: string, extra: Obj, payments: Obj | null) => {
  state.list.push(listItem(n, type, status, { voucherDate: tag(date) }));
  state.docs.set(id(n), sales(n, { voucherStatus: status, voucherDate: tag(date), ...extra }));
  if (payments) state.payments.set(id(n), payments);
};
/** 1.000 € zu 19 % und 1.000 € zu 7 % */
const gemischt: Obj = {
  totalPrice: { currency: "EUR", totalNetAmount: 2000, totalGrossAmount: 2260, totalTaxAmount: 260 },
  taxAmounts: [
    { taxRatePercentage: 19, taxAmount: 190, netAmount: 1000 },
    { taxRatePercentage: 7, taxAmount: 70, netAmount: 1000 },
  ],
};
const nur7 = (n: number, voucherType: string): Obj => ({
  totalPrice: { currency: "EUR", totalNetAmount: 1000, totalGrossAmount: 1070, totalTaxAmount: 70 },
  taxAmounts: [{ taxRatePercentage: 7, taxAmount: 70, netAmount: 1000 }],
  relatedVouchers: [{ id: id(n), voucherNumber: `B${n}`, voucherType }],
});
const verrechnet = (creditDate: string, payDate: string): Obj => ({
  ...paid(1190, payDate),
  paymentItems: [
    { paymentItemType: "partPaymentCreditNote", postingDate: tag(creditDate), amount: 1070, currency: "EUR" },
    { paymentItemType: "manualPayment", postingDate: tag(payDate), amount: 1190, currency: "EUR" },
  ],
});

describe.skipIf(!testDatabaseUrl)("Lexware Office: Abschlagsrechnungen bei Soll, Randfälle (#4638, Postgres)", () => {
  let lex: typeof import("./lexoffice.ts") & typeof import("./umzug-abgleich.ts");
  let sql: postgres.Sql;
  beforeAll(async () => {
    kontoLeeren();
    sql = await setupTestDb();
    lex = { ...(await import("./lexoffice.ts")), ...(await import("./umzug-abgleich.ts")) };
    const { LexofficeClient } = await import("@haben/import");
    lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await sql`insert into company (id, name, versteuerung) values (1, 'Testfirma', 'soll')`;
    // Letzter Beleg im Dezember, bezahlt im Januar; 2025 gibt es keinen Beleg
    beleg(1, "downpaymentinvoice", "paid", "2024-12-10", {}, paid(1190, "2025-01-15"));
    // Der Teil zu 7 % ist gutgeschrieben, die 1.190 € danach sind der Teil zu 19 %
    beleg(2, "downpaymentinvoice", "paid", "2024-03-10", gemischt, verrechnet("2024-04-02", "2024-05-06"));
    beleg(3, "creditnote", "paidoff", "2024-04-02", nur7(2, "downpaymentinvoice"), null);
    beleg(4, "downpaymentinvoice", "paid", "2024-06-10", gemischt, verrechnet("2024-07-02", "2024-08-06"));
    beleg(5, "creditnote", "paidoff", "2024-07-02", nur7(4, "invoice"), null);
    // Bauleistung nach § 13b, erst 2026 bezahlt: zählt im Monat der Rechnung
    const bauleistung = {
      totalPrice: { currency: "EUR", totalNetAmount: 1000, totalGrossAmount: 1000, totalTaxAmount: 0 },
      taxAmounts: [{ taxRatePercentage: 0, taxAmount: 0, netAmount: 1000 }],
      taxConditions: { taxType: "constructionService13b" },
    };
    beleg(6, "downpaymentinvoice", "paid", "2024-11-10", bauleistung, paid(1000, "2026-01-15"));
    await lex.saveApiKey("test-user", KEY);
    await lex.startImport("test-user", { wait: true });
    expect((await lex.latestImport())!.progress).toMatchObject({ imported: 6, failed: [] });
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });
  const monate = async () =>
    Object.fromEntries((await lex.reconciliation()).years.flatMap((y) => y.vat.map((m) => [m.month, [m.kz81, m.tax81, m.kz86, m.tax86]])));

  it("zeigt das Jahr einer Zahlung auch ohne Belege darin", async () => {
    expect((await monate())["2025-01"]).toEqual([100_000, 19_000, 0, 0]);
  });
  it("zeigt kein Jahr, in dem nur ein Abschlag aus Kz 60 bezahlt wurde", async () => {
    expect((await lex.reconciliation()).years.map((y) => y.year)).toEqual([2025, 2024]);
  });
  it.each([
    ["downpaymentinvoice", "2024-05"],
    ["invoice", "2024-08"],
  ])("verteilt die Zahlung auf die Steuersätze, die nach der Gutschrift bleiben (Bezug %s)", async (_, month) => {
    expect((await monate())[month]).toEqual([100_000, 19_000, 0, 0]);
  });
});

describe("advanceVouchers", () => {
  const betraege = { net: 70_000, tax: 13_300, gross: 83_300, taxes: [{ rate: 1900, net: 70_000, tax: 13_300 }] };
  const row = {
    ...betraege,
    source: "lexoffice" as const,
    lexofficeId: "AR-1",
    type: "downpaymentinvoice",
    status: "paid",
    payment: null,
    relatedVouchers: null,
  };

  it("lässt Abschlagsrechnungen aus sevDesk beim Belegdatum", () => {
    expect([...advanceVouchers([{ ...row, source: "sevdesk", status: "open" }])]).toEqual([]);
  });
  it("nimmt keine Gutschrift gleicher Höhe zu einem anderen Beleg", () => {
    const payment = {
      status: "balanced",
      openAmount: 0,
      paidDate: null,
      items: [{ type: "partPaymentCreditNote", date: "2025-04-02", amount: 83_300 }],
    } as LegacyPayment;
    const credit = { ...row, lexofficeId: "GS-1", type: "creditnote", gross: -83_300, relatedVouchers: [{ id: "RE-9", voucherType: "invoice" }] };
    expect([...advanceVouchers([{ ...row, payment }, credit])]).toEqual([]);
  });
  const stand = (...items: LegacyPayment["items"]) => ({ status: "balanced", openAmount: 0, paidDate: null, items }) as LegacyPayment;

  it("hält eine Verrechnung über 0 € für keine", () => {
    const payment = stand({ type: "partPaymentCreditNote", date: "2025-02-03", amount: 0 }, { type: "manualPayment", date: "2025-02-03", amount: 83_300 });
    expect([...advanceVouchers([{ ...row, payment }])]).toEqual(["AR-1"]);
  });
  it("nimmt bei zwei Bezügen die Rechnung, an der die Verrechnung steht", () => {
    const advance = { ...row, payment: stand({ type: "manualPayment", date: "2025-02-03", amount: 83_300 }) };
    const invoice = { ...row, lexofficeId: "RE-1", type: "invoice", payment: stand({ type: "partPaymentCreditNote", date: "2025-04-02", amount: 59_500 }) };
    const credit = {
      ...row,
      net: -50_000,
      tax: -9_500,
      gross: -59_500,
      taxes: [{ rate: 1900, net: -50_000, tax: -9_500 }],
      lexofficeId: "GS-1",
      type: "creditnote",
      relatedVouchers: [{ id: "AR-1" }, { id: "RE-1" }],
    };
    expect(creditedInvoices([advance, invoice, credit]).get("RE-1")).toEqual({ date: "2025-04-02", shares: [{ rate: 1900, base: 50_000, tax: 9_500 }] });
  });
});
