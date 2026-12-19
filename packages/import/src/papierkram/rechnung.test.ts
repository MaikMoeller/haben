import { describe, expect, it } from "vitest";
import { mapPapierkramInvoice } from "./rechnung.ts";

const position = (vat_rate: string, total_net: number, total_vat: number, total_gross: number) => ({
  type_of: "position",
  vat_rate,
  total_net,
  total_vat,
  total_gross,
});

// Ausschnitte aus den verfremdeten Originalantworten in #416 (Kommentar 6736346706).
const paid = {
  id: 400003,
  type: "invoice",
  type_of: "",
  document_date: "2026-10-11",
  due_date: "2026-10-25",
  supply_date: "supply_date-beispiel-2",
  invoice_no: "X-0381-5051",
  paid_at_date: "2026-10-12",
  gross: false,
  state: "paid",
  record_state: "active",
  total_net: 156.44,
  total_vat: 29.73,
  total_gross: 186.17,
  down_payment_total_gross: 0,
  outstanding_amount: "186.17",
  billing: { company: "company-beispiel-2" },
  customer: { id: 100002, name: "name-beispiel-6" },
  document_charges: [],
  line_items: [position("19%", 156.44, 29.73, 186.17)],
};

describe("Papierkram-Rechnungen", () => {
  it("übernimmt Nummer, Termine, Kontakt und belegtes Ausgleichsdatum", () => {
    expect(mapPapierkramInvoice(paid)).toMatchObject({
      voucher: {
        lexofficeId: "papierkram/invoice/400003",
        type: "invoice",
        direction: "einnahme",
        contactLexofficeId: "100002",
        contactName: "company-beispiel-2",
        currency: "EUR",
        number: "X-0381-5051",
        date: "2026-10-11",
        dueDate: "2026-10-25",
        serviceFrom: null,
        serviceTo: null,
        status: "paid",
        net: 15644,
        tax: 2973,
        gross: 18617,
        taxes: [{ rate: 1900, net: 15644, tax: 2973 }],
      },
      payment: { status: "balanced", openAmount: 0, paidDate: "2026-10-12", items: [] },
      amountDue: 18617,
      taxBreakdownKnown: true,
    });
  });

  it("gleicht Rundungscent am Kopf ab und kennt bei unpaid den Restbetrag nicht", () => {
    const mapped = mapPapierkramInvoice({
      ...paid,
      id: 400004,
      state: "unpaid",
      paid_at_date: null,
      total_net: 59.12,
      total_vat: 11.24,
      total_gross: 70.35,
      outstanding_amount: "70.35",
      line_items: [position("19%", 39.67, 7.54, 47.21), position("19%", 19.44, 3.69, 23.14)],
    });
    expect(mapped).toMatchObject({
      voucher: { status: "unknown", gross: 7035, net: 5911, tax: 1124, taxes: [{ rate: 1900, net: 5911, tax: 1124 }] },
      payment: { status: "unknown", openAmount: null, paidDate: null, items: [] },
      amountDue: 7035,
      taxBreakdownKnown: true,
    });
  });

  it("liefert auch bei overpaid weder Einzelzahlungen noch einen angenommenen Überzahlungsbetrag", () => {
    const mapped = mapPapierkramInvoice({
      ...paid,
      id: 400007,
      state: "overpaid",
      document_date: "2024-01-11",
      due_date: "2024-01-25",
      paid_at_date: "2024-01-15",
      total_net: 269.31,
      total_vat: 51.17,
      total_gross: 320.48,
      outstanding_amount: "320.48",
      line_items: [position("19%", 11.24, 2.14, 13.38), position("19%", 234.74, 44.6, 279.35), position("19%", 23.33, 4.44, 27.77)],
    });
    expect(mapped).toMatchObject({
      voucher: { status: "paid", gross: 32048 },
      payment: { status: "balanced", openAmount: 0, paidDate: "2024-01-15", items: [] },
      taxBreakdownKnown: true,
    });
  });

  it.each([null, "2026-02-29", "2026-10-12 später"])("lässt bei ungültigem Ausgleichsdatum %s die Historie offen", (paid_at_date) => {
    expect(mapPapierkramInvoice({ ...paid, paid_at_date }).payment).toEqual({ status: "unknown", openAmount: null, paidDate: null, items: [] });
  });

  it("unterscheidet archivierte von stornierten Rechnungen", () => {
    expect(mapPapierkramInvoice({ ...paid, record_state: "archived" }).voucher.status).toBe("paid");
    expect(mapPapierkramInvoice({ ...paid, state: "canceled", record_state: "archived", paid_at_date: null })).toMatchObject({
      voucher: { status: "voided" },
      payment: { status: "cancelled", openAmount: null, paidDate: null, items: [] },
    });
  });

  it("übernimmt einen Abschlag als eigenen Beleg auch bei Zahlung vor dem Belegdatum", () => {
    expect(
      mapPapierkramInvoice({
        ...paid,
        id: 400005,
        type_of: "down_payment",
        document_date: "2025-10-11",
        paid_at_date: "2025-10-01",
        total_net: 1305,
        total_vat: 247.95,
        total_gross: 1552.95,
        outstanding_amount: "1552.95",
        line_items: [position("19%", 1305, 247.95, 1552.95)],
      }),
    ).toMatchObject({
      voucher: { type: "downpaymentinvoice", gross: 155295, tax: 24795 },
      payment: { status: "balanced", paidDate: "2025-10-01", items: [] },
    });
  });

  it("zieht bei der Schlussrechnung mit eindeutigem Steuersatz die Abschläge ab", () => {
    expect(
      mapPapierkramInvoice({
        ...paid,
        id: 400006,
        type_of: "closing",
        document_date: "2025-10-18",
        due_date: "2025-11-01",
        paid_at_date: "2025-10-20",
        total_net: 6923.68,
        total_vat: 1315.51,
        total_gross: 8239.18,
        down_payment_total_gross: -7764.75,
        outstanding_amount: "474.43",
        document_charges: [{ type_of: "document_discount", discount_calculated: 769.3 }],
        line_items: [
          { type_of: "group" },
          position("19%", 1409.4, 267.79, 1677.19),
          position("19%", 1879.2, 357.05, 2236.25),
          { type_of: "group" },
          position("19%", 234.9, 44.64, 279.54),
          position("19%", 939.6, 178.52, 1118.12),
          position("19%", 704.7, 133.89, 838.59),
          position("19%", 2290.28, 435.15, 2725.43),
          { type_of: "group" },
          position("19%", 234.9, 44.63, 279.53),
        ],
      }),
    ).toMatchObject({
      voucher: { gross: 47443, net: 39867, tax: 7576, taxes: [{ rate: 1900, net: 39867, tax: 7576 }] },
      payment: { status: "balanced", openAmount: 0, paidDate: "2025-10-20", items: [] },
      amountDue: 47443,
      taxBreakdownKnown: true,
    });
  });

  const mixed = {
    ...paid,
    total_net: 200,
    total_vat: 26,
    total_gross: 226,
    outstanding_amount: "226.00",
    line_items: [position("7%", 100, 7, 107), position("19%", 100, 19, 119)],
  };

  it("behält bei mehreren Steuersätzen die Positionen je Satz", () => {
    const mapped = mapPapierkramInvoice(mixed);
    expect(mapped.taxBreakdownKnown).toBe(true);
    expect(mapped.voucher.taxes).toEqual([
      { rate: 700, net: 10000, tax: 700 },
      { rate: 1900, net: 10000, tax: 1900 },
    ]);
  });

  it("liest die Kleinunternehmer-Kennzeichnung und ein eindeutiges Leistungsdatum aus OpenAPI-Beispielen", () => {
    expect(
      mapPapierkramInvoice({
        ...paid,
        supply_date: "2026-08-28 13:41:34 +0200",
        total_net: 100,
        total_vat: 0,
        total_gross: 100,
        outstanding_amount: "100.0",
        line_items: [position("0% Ohne USt (Kleinunternehmer)", 100, 0, 100)],
      }),
    ).toMatchObject({
      voucher: { serviceFrom: "2026-08-28", serviceTo: "2026-08-28", taxes: [{ rate: 0, net: 10000, tax: 0 }] },
      taxBreakdownKnown: true,
    });
  });

  it("ordnet einen dokumentierten Aufschlag dem einzigen Satz zu", () => {
    expect(
      mapPapierkramInvoice({
        ...paid,
        total_net: 130,
        total_vat: 24.7,
        total_gross: 154.7,
        outstanding_amount: "154.70",
        line_items: [position("19%", 100, 19, 119)],
        document_charges: [{ type_of: "document_surcharge", discount_calculated: 30 }],
      }),
    ).toMatchObject({ voucher: { taxes: [{ rate: 1900, net: 13000, tax: 2470 }] }, taxBreakdownKnown: true });
  });

  it("bewahrt bei unbekanntem Abschlagsteuersatz die Originalbeträge und führt den Zahlbetrag getrennt", () => {
    const mapped = mapPapierkramInvoice({ ...mixed, type_of: "closing", down_payment_total_gross: -119, outstanding_amount: "107.00" });
    expect(mapped).toMatchObject({ voucher: { gross: 22600, net: 20000, tax: 2600, taxes: [] }, amountDue: 10700, taxBreakdownKnown: false });
  });

  it.each([
    { line_items: undefined },
    { line_items: [position("7%", 50, 7, 57), position("19%", 100, 19, 119)] },
    { line_items: [position("Sonderfall", 100, 7, 107), position("19%", 100, 19, 119)] },
    {
      total_net: 190,
      total_vat: 24.7,
      total_gross: 214.7,
      outstanding_amount: "214.70",
      document_charges: [{ type_of: "document_discount", discount_calculated: 10 }],
    },
  ])("markiert eine fehlende oder widersprüchliche Steueraufteilung zur Prüfung (%j)", (change) => {
    expect(mapPapierkramInvoice({ ...mixed, ...change })).toMatchObject({ voucher: { taxes: [] }, taxBreakdownKnown: false });
  });
});
