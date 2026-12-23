import { describe, expect, it } from "vitest";
import { classifyStripeCreditNote, classifyStripeInvoice, servicePeriod, stripeTaxLines } from "./documents.ts";
import { stripeCreditNoteSchema, stripeInvoiceLineSchema, stripeInvoiceSchema, stripeTaxRateSchema, type StripeInvoice } from "./documents-schema.ts";

const unix = (iso: string) => Date.parse(iso) / 1000;

/** Erfundene Steuersätze; wie ältere Sätze nennt `txr_19` weder Land noch Art */
const taxRates = new Map(
  [
    { id: "txr_19", percentage: 19 },
    { id: "txr_7", percentage: 7, country: "DE", tax_type: "vat" },
    { id: "txr_16", percentage: 16 },
    { id: "txr_19001", percentage: 19.001 },
    { id: "txr_de_text", percentage: 19, jurisdiction: "Deutschland" },
    { id: "txr_de_berlin", percentage: 19, country: "DE", jurisdiction: "Berlin", tax_type: "vat" },
    { id: "txr_cy", percentage: 19, country: "CY", tax_type: "vat" },
    { id: "txr_cy_text", percentage: 19, jurisdiction: "CY" },
    { id: "txr_ohne_land", percentage: 19, tax_type: "vat" },
    { id: "txr_ny", percentage: 7, tax_type: "sales_tax", state: "NY" },
    { id: "txr_0_at", percentage: 0, country: "AT", tax_type: "vat" },
  ].map((rate) => [rate.id, stripeTaxRateSchema.parse(rate)]),
);

const tax = (id: string, net: number, amount: number) => ({ amount, taxable_amount: net, type: "tax_rate_details", tax_rate_details: { tax_rate: id } });
const line = (start: string, end: string, amount = 500, parent: Record<string, unknown> = { subscription_item_details: {} }) =>
  stripeInvoiceLineSchema.parse({ id: `il_${start}`, amount, period: { start: unix(start), end: unix(end) }, parent });

/** 5,00 € zu 19 %, ausgestellt am 30.09.2026 an einen Kunden in Berlin */
const invoice = (overrides: Record<string, unknown> = {}) =>
  stripeInvoiceSchema.parse({
    id: "in_beispiel1",
    number: "ABCD1234-0001",
    status_transitions: { finalized_at: unix("2026-09-30T12:00:00Z"), voided_at: null },
    currency: "eur",
    total: 595,
    total_excluding_tax: 500,
    total_taxes: [tax("txr_19", 500, 95)],
    issuer: { type: "self" },
    customer: "cus_beispiel1",
    customer_name: "Muster GmbH",
    customer_email: "rechnung@muster.example",
    customer_address: { line1: "Musterweg 1", line2: "Hinterhaus", postal_code: "10115", city: "Berlin", country: "DE" },
    customer_tax_ids: [],
    lines: { data: [line("2026-09-30T12:00:00Z", "2026-10-30T12:00:00Z")], has_more: false },
    invoice_pdf: "https://pay.stripe.com/invoice/acct_x/live_y/pdf?s=ap",
    ...overrides,
  });

/** Dieselbe Rechnung über 20,00 € ohne Steuer an einen Kunden in `country` */
const untaxed = (country: string, taxIds: { type: string; value: string | null }[] = [], address: Record<string, unknown> = {}) =>
  invoice({
    total: 2000,
    total_excluding_tax: 2000,
    total_taxes: [],
    customer_address: { line1: "Main Street 1", postal_code: "1010", city: "Musterstadt", country, ...address },
    customer_tax_ids: taxIds,
  });

const classify = (value: ReturnType<typeof invoice>) => classifyStripeInvoice(value, taxRates);
const unclear = (reason: RegExp) => ({ kind: "unclear", reason: expect.stringMatching(reason) });

describe("stripeTaxLines", () => {
  const totals = (total: number, net: number, ...taxes: NonNullable<StripeInvoice["total_taxes"]>) => ({ total, total_excluding_tax: net, total_taxes: taxes });

  it("nimmt den Steuerausweis der Rechnung nach Rabatt, je Satz zusammengefasst, und führt Unbesteuertes unter 0 %", () => {
    // 25,00 € Liste mit 10 % Rabatt: Stripe rechnet die Steuer auf 22,50 €
    expect(stripeTaxLines(totals(2678, 2250, tax("txr_19", 2250, 428)), taxRates)).toEqual([{ rate: 1900, net: 2250, tax: 428 }]);
    expect(stripeTaxLines(totals(1909, 1700, tax("txr_7", 700, 49), tax("txr_19", 400, 76), tax("txr_de_text", 600, 84)), taxRates)).toEqual([
      { rate: 1900, net: 1000, tax: 160 },
      { rate: 700, net: 700, tax: 49 },
    ]);
    expect(stripeTaxLines(totals(2000, 2000), taxRates)).toEqual([{ rate: 0, net: 2000, tax: 0 }]);
    // Kein Ausweis: ein eigener Satz zu 0 % für Reverse Charge, ein Kunde mit `tax_exempt` trotz Satz an der Rechnung
    for (const id of ["txr_0_at", "txr_19"]) {
      expect(stripeTaxLines(totals(2000, 2000, tax(id, 2000, 0)), taxRates)).toEqual([{ rate: 0, net: 2000, tax: 0 }]);
    }
    // `total_excluding_tax` kann fehlen, dann ist das Netto der Betrag ohne die Steuer; das Land zählt vor der Bezeichnung
    expect(stripeTaxLines({ total: 595, total_excluding_tax: null, total_taxes: [tax("txr_de_berlin", 500, 95)] }, taxRates)).toEqual([
      { rate: 1900, net: 500, tax: 95 },
    ]);
  });

  it("rechnet Netto nicht unter 0 %, wenn Stripe zur Steuer keinen steuerpflichtigen Betrag nennt", () => {
    const withoutBase = { ...tax("txr_19", 0, 1900), taxable_amount: null };
    expect(stripeTaxLines(totals(11_900, 10_000, withoutBase), taxRates)).toMatch(/keinen steuerpflichtigen Betrag/);
  });

  it("lehnt einen Ausweis ab, der nicht zum Betrag passt", () => {
    expect(stripeTaxLines(totals(600, 500, tax("txr_19", 500, 95)), taxRates)).toMatch(/passt nicht zum Betrag/);
    expect(stripeTaxLines(totals(595, 500, tax("txr_19", 600, 95)), taxRates)).toMatch(/passt nicht zum Betrag/);
    // 100,00 € zu 19 % gegen eine Minderung von 50,00 € zu 7 %
    expect(stripeTaxLines(totals(6550, 5000, tax("txr_19", 10_000, 1900), tax("txr_7", -5000, -350)), taxRates)).toMatch(/negativem Betrag bei 7 %/);
  });

  it.each([
    ["txr_cy", /für „CY“/],
    ["txr_cy_text", /für „CY“/],
    ["txr_ohne_land", /ohne Land/],
    ["txr_ny", /anderen Steuerart oder Region/],
    ["txr_16", /Steuersatz 16 %/],
    ["txr_19001", /Steuersatz 19,001 %/],
    ["txr_unbekannt", /nicht gefunden/],
  ])("nennt den Grund, warum %s keine Umsatzsteuer für Haben ist", (id, reason) => {
    expect(stripeTaxLines(totals(595, 500, tax(id, 500, 95)), taxRates)).toMatch(reason);
  });
});

describe("servicePeriod", () => {
  it("Abo: letzter Tag vor dem Beginn des nächsten Zeitraums, in deutscher Zeit", () => {
    // Kalendermonat September in UTC: Er endet in Deutschland am 1. Oktober um 2 Uhr und gehört trotzdem in den September
    expect(servicePeriod([line("2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z")])).toEqual({ from: "2026-09-01", to: "2026-09-30" });
    expect(servicePeriod([line("2026-08-14T09:30:00Z", "2026-09-14T09:30:00Z")])).toEqual({ from: "2026-08-14", to: "2026-09-13" });
    // Ein Zeitraum innerhalb eines Tages endet an diesem Tag
    expect(servicePeriod([line("2026-09-10T08:00:00Z", "2026-09-10T15:00:00Z")])).toEqual({ from: "2026-09-10", to: "2026-09-10" });
  });

  it("Einzelposten: Das Ende zählt mit, außer es ist auch dort der Beginn des nächsten Zeitraums", () => {
    const item = (details: Record<string, unknown> = {}) => ({ invoice_item_details: { proration: false, subscription: null, ...details } });
    const period = ["2026-09-15T10:00:00Z", "2026-10-01T16:00:00Z", 500] as const;
    expect(servicePeriod([line(...period, item())])).toEqual({ from: "2026-09-15", to: "2026-10-01" });
    // Anteilige Abrechnung und Einrichtung eines Abos (`add_invoice_items` übernehmen seinen Zeitraum), dazu ein Posten über ganze Tage
    expect(servicePeriod([line(...period, item({ proration: true }))])).toEqual({ from: "2026-09-15", to: "2026-09-30" });
    expect(servicePeriod([line(...period, item({ subscription: "sub_beispiel1" }))])).toEqual({ from: "2026-09-15", to: "2026-09-30" });
    expect(servicePeriod([line("2026-09-01T10:00:00Z", "2026-10-01T10:00:00Z", 500, item())])).toEqual({ from: "2026-09-01", to: "2026-09-30" });
    // Kalendermonat in deutscher Zeit (mit dem Ende der Sommerzeit) und in UTC: 23:59:59 Uhr UTC ist in Deutschland schon der Erste
    expect(servicePeriod([line("2026-09-30T22:00:00Z", "2026-10-31T23:00:00Z", 500, item())])).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(servicePeriod([line("2026-12-01T00:00:00Z", "2026-12-31T23:59:59Z", 500, item())])).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(servicePeriod([line("2026-09-15T10:00:00Z", "2026-10-01T00:00:00Z", 500, item())])).toEqual({ from: "2026-09-15", to: "2026-09-30" });
  });

  it("reicht über alle Positionen, die etwas kosten; Stripe nennt die jüngste zuerst", () => {
    const lines = [line("2026-09-01T10:00:00Z", "2026-09-20T10:00:00Z"), line("2026-08-01T10:00:00Z", "2026-09-01T10:00:00Z")];
    expect(servicePeriod(lines)).toEqual({ from: "2026-08-01", to: "2026-09-19" });
    // Kostenlos, gutgeschriebene Restzeit des alten Tarifs, Nachlass ohne Zeitraum
    const others = [
      line("2026-09-30T10:00:00Z", "2026-10-30T10:00:00Z", 0),
      line("2026-09-15T10:00:00Z", "2027-01-15T10:00:00Z", -2000),
      line("2026-07-20T12:00:00Z", "2026-07-20T12:00:00Z", -500),
    ];
    expect(servicePeriod([...others, ...lines])).toEqual({ from: "2026-08-01", to: "2026-09-19" });
  });

  it("null, wenn eine Position keinen Zeitraum nennt, sondern nur, wann sie angelegt wurde", () => {
    const created = line("2026-09-28T12:00:00Z", "2026-09-28T12:00:00Z");
    expect(servicePeriod([created])).toBeNull();
    expect(servicePeriod([line("2026-08-28T12:00:00Z", "2026-09-28T12:00:00Z"), created])).toBeNull();
    expect(servicePeriod([])).toBeNull();
  });
});

describe("classifyStripeInvoice", () => {
  it("übernimmt Nummer, Daten, Steuer je Satz und Käufer", () => {
    expect(classify(invoice({ customer_tax_ids: [{ type: "eu_vat", value: "de 123 456 789" }], due_date: unix("2026-10-14T12:00:00Z") }))).toEqual({
      kind: "document",
      document: {
        stripeId: "in_beispiel1",
        number: "ABCD1234-0001",
        issueDate: "2026-09-30",
        dueDate: "2026-10-14",
        // Abo im Voraus: Die Leistung endet nach dem Rechnungsdatum
        serviceFrom: "2026-09-30",
        serviceTo: "2026-10-29",
        currency: "EUR",
        taxes: [{ rate: 1900, net: 500, tax: 95 }],
        taxTreatment: "regulaer",
        buyer: {
          customerId: "cus_beispiel1",
          name: "Muster GmbH",
          email: "rechnung@muster.example",
          strasse: "Musterweg 1, Hinterhaus",
          plz: "10115",
          ort: "Berlin",
          land: "DE",
          ustId: "DE123456789",
        },
        pdfUrl: "https://pay.stripe.com/invoice/acct_x/live_y/pdf?s=ap",
        voidedOn: null,
      },
    });
  });

  it("nimmt das Datum auf der Rechnung in deutscher Zeit, ohne Fälligkeit diesen Tag", () => {
    // 22:30 Uhr UTC am 30.09. ist in Deutschland schon der 1. Oktober
    const late = invoice({ status_transitions: { finalized_at: unix("2026-09-30T22:30:00Z") } });
    expect(classify(late)).toMatchObject({ document: { issueDate: "2026-10-01", dueDate: "2026-10-01" } });
    const backdated = invoice({ effective_at: unix("2026-08-31T10:00:00Z") });
    expect(classify(backdated)).toMatchObject({ document: { issueDate: "2026-08-31", dueDate: "2026-08-31" } });
    const postdated = invoice({ effective_at: unix("2026-10-20T10:00:00Z"), due_date: unix("2026-10-14T10:00:00Z") });
    expect(classify(postdated)).toMatchObject({ document: { issueDate: "2026-10-20", dueDate: "2026-10-20" } });
  });

  it("nennt den Tag des Stornos; ohne Leistungszeitraum bei Stripe bleibt er leer", () => {
    const created = { data: [line("2026-09-28T12:00:00Z", "2026-09-28T12:00:00Z")], has_more: false };
    const voided = { finalized_at: unix("2026-09-30T12:00:00Z"), voided_at: unix("2026-10-01T22:30:00Z") };
    expect(classify(invoice({ lines: created, status_transitions: voided }))).toMatchObject({
      document: { serviceFrom: null, serviceTo: null, voidedOn: "2026-10-02" },
    });
  });

  it("ohne Steuer: Unternehmen im EU-Ausland Reverse Charge, Drittland nicht steuerbar", () => {
    const twice = ["ATU12345678", "atu 123 456 78"].map((value) => ({ type: "eu_vat", value }));
    expect(classify(untaxed("AT", twice))).toMatchObject({ document: { taxTreatment: "reverse_charge", buyer: { ustId: "ATU12345678" } } });
    expect(classify(untaxed("CH", [{ type: "ch_vat", value: "CHE-123.456.789 MWST" }]))).toMatchObject({
      document: { taxTreatment: "drittland", taxes: [{ rate: 0, net: 2000, tax: 0 }], buyer: { ustId: "" } },
    });
  });

  it("mit deutscher Steuer regulär, auch bei einem Kunden im Ausland", () => {
    const address = { line1: "Ring 1", postal_code: "1010", city: "Wien", country: "AT" };
    expect(classify(invoice({ customer_address: address }))).toMatchObject({ document: { taxTreatment: "regulaer" } });
    expect(classify(invoice({ customer_address: address, customer_tax_ids: [{ type: "eu_vat", value: "ATU12345678" }] }))).toMatchObject(
      unclear(/EU-Ausland mit USt-IdNr/),
    );
  });

  it("liest das Land auch als Text; unbekannter Text gilt nicht als Ausland", () => {
    expect(classify(invoice({ customer_address: { line1: "Musterweg 1", postal_code: "10115", city: "Berlin", country: "Germany" } }))).toMatchObject({
      document: { taxTreatment: "regulaer", buyer: { land: "DE", strasse: "Musterweg 1" } },
    });
    expect(classify(untaxed("Germany"))).toMatchObject(unclear(/Kunde in Deutschland/));
    expect(classify(untaxed("Austria", [{ type: "eu_vat", value: "ATU12345678" }]))).toMatchObject({
      document: { taxTreatment: "reverse_charge", buyer: { land: "AT" } },
    });
    expect(classify(untaxed("Utopia"))).toMatchObject(unclear(/kein Ländercode/));
  });

  it("nimmt ohne Namen die E-Mail-Adresse", () => {
    expect(classify(invoice({ customer_name: " " }))).toMatchObject({ document: { buyer: { name: "rechnung@muster.example" } } });
  });

  it("rät bei Versand nicht, ob ohne Steuer geliefert wurde; mit deutscher Steuer ist es gleich", () => {
    const shipping = { shipping_cost: { amount_total: 590 } };
    expect(classify({ ...untaxed("AT", [{ type: "eu_vat", value: "ATU12345678" }]), ...shipping })).toMatchObject(unclear(/Versand/));
    expect(classify({ ...untaxed("CH"), shipping_details: { address: { country: "CH" } } })).toMatchObject(unclear(/Versand/));
    expect(classify(invoice(shipping))).toMatchObject({ document: { taxTreatment: "regulaer" } });
  });

  it("lässt Entwürfe weg; über 0 € gibt es nichts zu übernehmen, außer es steht Steuer darauf", () => {
    expect(classify(invoice({ number: null, status_transitions: { finalized_at: null } }))).toBeNull();
    expect(classify(invoice({ total: 0, total_excluding_tax: 0, total_taxes: [] }))).toMatchObject({ kind: "zero", number: "ABCD1234-0001" });
    // 5,00 € zu 19 % gegen eine Gutschrift von 5,95 € ohne Steuer
    expect(classify(invoice({ total: 0, total_excluding_tax: -95 }))).toMatchObject(unclear(/0 € mit ausgewiesener Steuer/));
  });

  it.each<[string, ReturnType<typeof invoice>, RegExp]>([
    ["Inland ohne Steuer", untaxed("DE"), /Kunde in Deutschland/],
    ["EU-Ausland ohne USt-IdNr.", untaxed("FR"), /ohne USt-IdNr\. und ohne Umsatzsteuer/],
    ["USt-IdNr. ohne Wert", untaxed("AT", [{ type: "eu_vat", value: null }]), /ohne USt-IdNr\. und ohne Umsatzsteuer/],
    ["USt-IdNr. mit falschem Aufbau", untaxed("AT", [{ type: "eu_vat", value: "ATU123" }]), /ATU123/],
    ["deutsche USt-IdNr. im EU-Ausland", untaxed("AT", [{ type: "eu_vat", value: "DE123456789" }]), /DE123456789/],
    [
      "mehrere USt-IdNrn.",
      untaxed("AT", [
        { type: "eu_vat", value: "ATU12345678" },
        { type: "eu_vat", value: "NL123456789B01" },
      ]),
      /mehreren USt-IdNrn\./,
    ],
    ["ohne Land", untaxed(""), /Land des Kunden fehlt/],
    ["kein Land", untaxed("XX"), /kein Ländercode/],
    ["Sondergebiet", untaxed("ES", [], { postal_code: "38001" }), /Sondergebiet \(Kanarische Inseln/],
    ["ohne Namen", invoice({ customer_name: null, customer_email: null }), /ohne Namen/],
    ["mit und ohne Steuer", invoice({ total: 695, total_excluding_tax: 600 }), /mit und ohne Umsatzsteuer/],
    ["Stripe Tax", invoice({ automatic_tax: { enabled: true } }), /Stripe Tax/],
    ["Connect, Aussteller", invoice({ issuer: { type: "account" } }), /Connect/],
    ["Connect, on_behalf_of", invoice({ on_behalf_of: "acct_beispiel2" }), /Connect/],
    ["negativer Betrag", invoice({ total: -595 }), /negativem Betrag/],
    ["ohne PDF", invoice({ invoice_pdf: null }), /kein PDF/],
    // Stripe nennt 595 JPY als 595, Haben läse 5,95 JPY
    ["Währung ohne Nachkommastellen", invoice({ currency: "jpy" }), /Betrag in JPY/],
    ["Währung ohne Nachkommastellen bei Stripe", invoice({ currency: "mga" }), /Betrag in MGA/],
    // Stripe nennt 5,000 KWD als 5000, Haben läse 50,00 KWD
    ["Währung mit drei Nachkommastellen", invoice({ currency: "kwd" }), /Betrag in KWD/],
  ])("rät nicht: %s", (_, value, reason) => {
    expect(classify(value)).toMatchObject(unclear(reason));
  });

  it("nimmt ISK an: Stripe nennt 119 ISK als 11900, obwohl die Währung keine Nachkommastellen hat", () => {
    const value = invoice({ currency: "isk", total: 11_900, total_excluding_tax: 10_000, total_taxes: [tax("txr_19", 10_000, 1900)] });
    expect(classify(value)).toMatchObject({ kind: "document", document: { currency: "ISK", taxes: [{ rate: 1900, net: 10_000, tax: 1900 }] } });
  });

  it("nennt den Tag des Stornos auch bei einer Rechnung, die es nicht einordnet", () => {
    const voided = invoice({
      invoice_pdf: null,
      status_transitions: { finalized_at: unix("2026-09-30T12:00:00Z"), voided_at: unix("2026-10-08T12:00:00Z") },
    });
    expect(classify(voided)).toMatchObject({ kind: "unclear", voidedOn: "2026-10-08" });
  });
});

describe("classifyStripeCreditNote", () => {
  const note = (overrides: Record<string, unknown> = {}) =>
    stripeCreditNoteSchema.parse({
      id: "cn_beispiel1",
      number: "ABCD1234-0001-CN-01",
      invoice: { id: "in_beispiel1", object: "invoice" },
      created: unix("2026-09-30T12:00:00Z"),
      currency: "eur",
      total: 595,
      total_excluding_tax: 500,
      total_taxes: [tax("txr_19", 500, 95)],
      pdf: "https://pay.stripe.com/credit_notes/acct_x/live_y/pdf?s=ap",
      ...overrides,
    });

  it("nennt die Rechnung, Datum, Steuer je Satz und den Tag des Stornos", () => {
    expect(classifyStripeCreditNote(note({ effective_at: unix("2026-10-02T12:00:00Z"), voided_at: unix("2026-10-08T12:00:00Z") }), taxRates)).toEqual({
      kind: "document",
      document: {
        stripeId: "cn_beispiel1",
        number: "ABCD1234-0001-CN-01",
        invoiceId: "in_beispiel1",
        issueDate: "2026-10-02",
        currency: "EUR",
        taxes: [{ rate: 1900, net: 500, tax: 95 }],
        pdfUrl: "https://pay.stripe.com/credit_notes/acct_x/live_y/pdf?s=ap",
        voidedOn: "2026-10-08",
      },
    });
  });

  it("trägt ohne `effective_at` den Tag, an dem sie angelegt wurde, in deutscher Zeit", () => {
    expect(classifyStripeCreditNote(note({ created: unix("2026-09-30T22:30:00Z") }), taxRates)).toMatchObject({ document: { issueDate: "2026-10-01" } });
  });

  it("rät nicht bei fremder Steuer oder ohne PDF; über 0 € gibt es nichts zu übernehmen", () => {
    expect(classifyStripeCreditNote(note({ total_taxes: [tax("txr_cy", 500, 95)] }), taxRates)).toMatchObject(unclear(/für „CY“/));
    expect(classifyStripeCreditNote(note({ pdf: null }), taxRates)).toMatchObject(unclear(/kein PDF/));
    expect(classifyStripeCreditNote(note({ currency: "jpy" }), taxRates)).toMatchObject(unclear(/Betrag in JPY/));
    expect(classifyStripeCreditNote(note({ currency: "kwd" }), taxRates)).toMatchObject(unclear(/Betrag in KWD/));
    expect(classifyStripeCreditNote(note({ total: 0, total_excluding_tax: 0, total_taxes: [] }), taxRates)).toMatchObject({ kind: "zero" });
  });
});
