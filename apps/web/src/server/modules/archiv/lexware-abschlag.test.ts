import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { fetchFn, id, KEY, kontoLeeren, listItem, type Obj, open, paid, sales, state } from "./test-lexware-konto.ts";

/*
 * Abschlagsrechnungen aus Lexware Office in der Umsatzsteuer je Monat (#4638). Vor der Leistung vereinnahmtes Entgelt ist auch bei
 * Soll erst mit der Zahlung zu versteuern (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG). Alle Daten erfunden.
 */
const tag = (date: string) => `${date}T00:00:00.000+01:00`;
const betraege = (net: number): Obj => ({
  totalPrice: { currency: "EUR", totalNetAmount: net, totalGrossAmount: net * 1.19, totalTaxAmount: net * 0.19 },
  taxAmounts: [{ taxRatePercentage: 19, taxAmount: net * 0.19, netAmount: net }],
});
const beleg = (n: number, type: string, status: string, date: string, net: number, payments: Obj | null, extra: Obj = {}) => {
  state.list.push(listItem(n, type, status, { voucherDate: tag(date) }));
  state.docs.set(id(n), sales(n, { voucherStatus: status, voucherDate: tag(date), ...betraege(net), ...extra }));
  if (payments) state.payments.set(id(n), payments);
};
const bezug = (n: number): Obj => ({ relatedVouchers: [{ id: id(n), voucherNumber: `B${n}`, voucherType: "downpaymentinvoice" }] });

describe.skipIf(!testDatabaseUrl)("Lexware Office: Abschlagsrechnungen in der Umsatzsteuer je Monat (#4638, Postgres)", () => {
  let lex: typeof import("./lexoffice.ts") & typeof import("./umzug-abgleich.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    kontoLeeren();
    sql = await setupTestDb();
    lex = { ...(await import("./lexoffice.ts")), ...(await import("./umzug-abgleich.ts")) };
    const { LexofficeClient } = await import("@haben/import");
    lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await sql`insert into company (id, name) values (1, 'Testfirma')`;

    // Der Probelauf aus dem Issue: 1.500 € Abschlag ohne Zahlung, 1.000 € Rechnung
    beleg(1, "downpaymentinvoice", "open", "2024-12-01", 1500, open(1785));
    beleg(2, "invoice", "open", "2024-12-05", 1000, open(1190));
    // Die Hälfte bezahlt, erst im Folgejahr
    beleg(3, "downpaymentinvoice", "open", "2024-12-10", 1000, { ...paid(595, "2025-01-15"), openAmount: 595, paymentStatus: "openRevenue" });
    // Ganz bezahlt und mit der Schlussrechnung über 3.000 € verrechnet
    beleg(4, "downpaymentinvoice", "paid", "2024-11-20", 1000, paid(1190, "2025-02-03"));
    beleg(5, "invoice", "open", "2025-03-20", 3000, open(2380), {
      closingInvoice: true,
      claimedGrossAmount: 2380,
      downPaymentDeductions: [
        { voucherType: "downpaymentinvoice", receivedGrossAmount: 1190, receivedNetAmount: 1000, receivedTaxAmount: 190, taxRatePercentage: 19 },
      ],
    });
    // Ohne Zahlung mit einer Gutschrift verrechnet
    beleg(6, "downpaymentinvoice", "paid", "2024-09-10", 700, paid(833, "2025-04-02", "partPaymentCreditNote"));
    beleg(7, "creditnote", "paidoff", "2025-04-02", 700, null, bezug(6));
    // Bezahlt, danach eine Gutschrift, die nicht verrechnet ist: Die Steuer mindert sich erst mit der Rückzahlung (§ 17 Abs. 2 Nr. 2
    // UStG), aber zu dieser Gutschrift liefert die API keine Zahlungen. Näherung nach Belegdatum
    beleg(8, "downpaymentinvoice", "paid", "2024-08-10", 400, paid(476, "2024-08-20"));
    beleg(9, "creditnote", "open", "2025-05-05", 400, null, bezug(8));
    // Bezahlt, aber die API liefert keine Zahlungen dazu
    beleg(10, "downpaymentinvoice", "paid", "2024-06-10", 300, null);
    // Mit einer Gutschrift verrechnet, deren Bezug fehlt (etwa aus der Sicherung)
    beleg(11, "downpaymentinvoice", "paid", "2024-07-10", 600, paid(714, "2025-06-02", "partPaymentCreditNote"));
    beleg(12, "creditnote", "paidoff", "2025-06-02", 600, null);
    // Die Gutschrift ist höher als die Verrechnung
    beleg(13, "downpaymentinvoice", "paid", "2024-04-10", 800, paid(476, "2025-07-01", "partPaymentCreditNote"));
    beleg(14, "creditnote", "open", "2025-07-01", 800, null, bezug(13));

    await lex.saveApiKey("test-user", KEY);
    await lex.startImport("test-user", { wait: true });
    expect((await lex.latestImport())!.progress).toMatchObject({ imported: 14, failed: [] });
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  const vat = async (versteuerung: "ist" | "soll", kontenrahmen: "SKR03" | "SKR04") => {
    await sql`update company set versteuerung = ${versteuerung}, kontenrahmen = ${kontenrahmen}`;
    const { years } = await lex.reconciliation();
    return Object.fromEntries(years.flatMap((y) => y.vat.map((m) => [m.month, [m.kz81, m.tax81]])).sort());
  };

  it("Soll: Abschläge zählen mit der Zahlung, die Schlussrechnung nur mit dem Rest", async () => {
    expect(await vat("soll", "SKR03")).toMatchObject({
      "2024-06": [30_000, 5_700],
      "2024-08": [40_000, 7_600],
      "2024-12": [100_000, 19_000],
      "2025-01": [50_000, 9_500],
      "2025-02": [100_000, 19_000],
      "2025-03": [200_000, 38_000],
      "2025-05": [-40_000, -7_600],
    });
  });

  it("Soll: mit einer Gutschrift ohne Geld verrechnet zählen beide nicht; passt sie nicht dazu, beide nach Belegdatum", async () => {
    const months = await vat("soll", "SKR04");
    expect(Object.keys(months).filter((m) => m === "2024-09" || m === "2025-04")).toEqual([]);
    expect(months).toMatchObject({
      "2024-07": [60_000, 11_400],
      "2025-06": [-60_000, -11_400],
      "2024-04": [80_000, 15_200],
      "2025-07": [-80_000, -15_200],
    });
  });

  it("Soll: kein weiterer Monat", async () => {
    const months = ["2024-04", "2024-06", "2024-07", "2024-08", "2024-12", "2025-01", "2025-02", "2025-03", "2025-05", "2025-06", "2025-07"];
    expect(Object.keys(await vat("soll", "SKR03"))).toEqual(months);
  });

  it("Ist: wie bisher nur die Zahlungen", async () => {
    expect(await vat("ist", "SKR04")).toEqual({
      "2024-08": [40_000, 7_600],
      "2025-01": [50_000, 9_500],
      "2025-02": [100_000, 19_000],
    });
  });
});
