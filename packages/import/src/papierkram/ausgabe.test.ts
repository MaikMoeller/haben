import { describe, expect, it } from "vitest";
import { mapPapierkramExpense } from "./ausgabe.ts";

// Verfremdeter echter Ausgabebeleg aus #416 (Kommentar 6736346706).
const expense = {
  type: "expense_voucher",
  id: 900001,
  name: "name-beispiel-35",
  due_date: "2026-05-08",
  document_date: "2026-05-07",
  description: "description-beispiel-17",
  entertainment_reason: "entertainment_reason-beispiel-1",
  flagged: null,
  provenance: "domestic",
  voucher_no: "X-1860-0093",
  state: "paid",
  record_state: "active",
  amount: 58.85,
  invoice_amount: 0,
  entertainment_persons: ["entertainment_persons-beispiel-1"],
  creditor: null,
  line_items: [
    { name: "name-beispiel-35", amount: 13.96, category: "Bewirtungskosten", vat_rate: "19%", billing: null, depreciation: null },
    { name: "name-beispiel-35", amount: 44.89, category: "Bewirtungskosten", vat_rate: "7%", billing: null, depreciation: null },
  ],
  documents: [],
};

describe("Papierkram-Ausgabebelege", () => {
  it("übernimmt den Bewirtungsbeleg mit Originalnummer, Positionen und beiden Steuersätzen", () => {
    const snapshot = structuredClone(expense);
    expect(mapPapierkramExpense(expense)).toEqual({
      voucher: {
        lexofficeId: "papierkram/expense_voucher/900001",
        type: "purchaseinvoice",
        direction: "ausgabe",
        number: "X-1860-0093",
        date: "2026-05-07",
        dueDate: "2026-05-08",
        serviceFrom: null,
        serviceTo: null,
        status: "paid",
        contactLexofficeId: null,
        contactName: "",
        currency: "EUR",
        gross: 5885,
        net: 5368,
        tax: 517,
        taxes: [
          { rate: 1900, net: 1173, tax: 223 },
          { rate: 700, net: 4195, tax: 294 },
        ],
        categories: [],
        fileIds: [],
        remark: "description-beispiel-17",
      },
      payment: { status: "unknown", openAmount: null, paidDate: null, items: [] },
      taxBreakdownKnown: true,
      positions: [
        { name: "name-beispiel-35", category: "Bewirtungskosten", gross: 1396, rate: 1900 },
        { name: "name-beispiel-35", category: "Bewirtungskosten", gross: 4489, rate: 700 },
      ],
    });
    expect(expense).toEqual(snapshot);
  });

  it("übernimmt die belegte Lieferantenreferenz; der Betrag zur Weiterberechnung gehört nicht zum Ausgabebetrag", () => {
    // Das OpenAPI-Beispiel zur Weiterberechnung enthält amount=150, invoice_amount=100.
    const mapped = mapPapierkramExpense({
      ...expense,
      state: "unpaid",
      creditor: { type: "company", id: 23, name: "Lieferant", supplier_no: "L-42" },
      voucher_no: null,
      due_date: "2026-02-29",
      amount: 150,
      invoice_amount: 100,
      line_items: [{ name: "Fremdleistung", amount: 150, vat_rate: "19%", billing: { amount: 100 } }],
    });
    expect(mapped).toMatchObject({
      voucher: { contactLexofficeId: "23", contactName: "Lieferant", number: "", dueDate: null, status: "unpaid", gross: 15000, tax: 2395 },
      payment: { status: "unknown", openAmount: null, paidDate: null, items: [] },
      taxBreakdownKnown: true,
    });
  });

  it.each([
    ["paid", "paid", "unknown"],
    ["partially_paid", "partially_paid", "unknown"],
    ["unpaid", "unpaid", "unknown"],
    ["canceled", "voided", "cancelled"],
    ["deleted", "voided", "cancelled"],
    ["unbekannt", "unknown", "unknown"],
  ])("ordnet den belegten Status %s ein, ohne aus der Archivierung einen Zahlungsvorgang abzuleiten", (state, status, paymentStatus) => {
    expect(mapPapierkramExpense({ ...expense, state, record_state: "archived" })).toMatchObject({
      voucher: { status },
      payment: { status: paymentStatus, openAmount: null, paidDate: null, items: [] },
    });
  });

  it.each([
    { line_items: null },
    { line_items: [] },
    { line_items: [{ amount: 58.85, vat_rate: null }] },
    { line_items: [{ amount: 58.85, vat_rate: "unbekannt" }] },
    { line_items: [{ amount: 58.85, vat_rate: "0.19" }] },
    { line_items: [{ amount: 58.85, vat_rate: "19 % (Sonderfall)" }] },
    { line_items: [{ amount: 58.84, vat_rate: "19%" }] },
    { line_items: [{ amount: null, vat_rate: "19%" }] },
    { provenance: "eu" },
    { provenance: "foreign" },
    { provenance: null },
  ])("bewahrt den Kopf-Bruttobetrag bei fehlender oder nicht belegbarer Steueraufteilung (%j)", (change) => {
    expect(mapPapierkramExpense({ ...expense, ...change })).toMatchObject({
      voucher: { gross: 5885, taxes: [] },
      taxBreakdownKnown: false,
    });
  });

  it("unterscheidet einen ausdrücklich ausgewiesenen Nullsatz von einem fehlenden Satz", () => {
    expect(mapPapierkramExpense({ ...expense, line_items: [{ amount: 58.85, vat_rate: "0%" }] })).toMatchObject({
      voucher: { gross: 5885, net: 5885, tax: 0, taxes: [{ rate: 0, net: 5885, tax: 0 }] },
      taxBreakdownKnown: true,
    });
  });

  it("fasst gleiche Sätze zusammen und behält jede Position mit ihrem Bruttobetrag", () => {
    const mapped = mapPapierkramExpense({
      ...expense,
      amount: 235,
      line_items: [
        { amount: 116, vat_rate: "16%" },
        { amount: 58, vat_rate: "16%" },
        { amount: 56, vat_rate: "7 %" },
        { amount: 5, vat_rate: "0%" },
      ],
    });
    expect(mapped.voucher.taxes).toEqual([
      { rate: 1600, net: 15000, tax: 2400 },
      { rate: 700, net: 5234, tax: 366 },
      { rate: 0, net: 500, tax: 0 },
    ]);
    expect(mapped.positions.map((position) => position.gross)).toEqual([11600, 5800, 5600, 500]);
  });

  it("behält Korrekturbeträge und ihre Steuer mit Vorzeichen bei", () => {
    expect(mapPapierkramExpense({ ...expense, amount: -119, line_items: [{ amount: -119, vat_rate: "19%" }] })).toMatchObject({
      voucher: { type: "purchasecreditnote", gross: -11900, net: -10000, tax: -1900, taxes: [{ rate: 1900, net: -10000, tax: -1900 }] },
      taxBreakdownKnown: true,
    });
  });

  it.each([{ amount: null }, { document_date: null }, { document_date: "2026-02-29" }, { type: "invoice" }])(
    "ersetzt fehlende oder ungültige Kopfdaten nicht durch Vermutungen (%j)",
    (change) => {
      expect(() => mapPapierkramExpense({ ...expense, ...change })).toThrow("Papierkram-Ausgabebeleg 900001 enthält ungültige Belegdaten");
    },
  );
});
