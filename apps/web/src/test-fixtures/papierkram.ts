import { expect, vi } from "vitest";

export const DOMAIN = "testfirma";
export const KEY = "papierkram-test-token";

const companies = [
  {
    id: 11,
    name: "Nordlicht GmbH",
    contact_type: "customer",
    customer_no: "K-16",
    postal_street: "Hafen 7",
    postal_zip: "28195",
    postal_city: "Bremen",
    postal_country: "Deutschland",
  },
  { id: 12, name: "Werkstatt Beispiel", contact_type: "supplier", supplier_no: "L-9", physical_country: "Österreich", record_state: "archived" },
];

export function mockPapierkram(pdfMissing = false, number = "RE-PK-1", expense = false) {
  return vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.host).toBe("testfirma.papierkram.de");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${KEY}`);
    const page = (entries: object[]) => Response.json({ type: "list", page: 1, has_more: false, entries });
    switch (url.pathname) {
      case "/api/v1/info":
        return Response.json({ api: { version: "1.0.0" } });
      case "/api/v1/contact/companies":
        return page(companies);
      case "/api/v1/contact/companies/11/persons":
        return page([{ id: 21, first_name: "Helene", last_name: "Beispiel", email: "helene@example.org", position: "Einkauf" }]);
      case "/api/v1/contact/companies/12/persons":
        return page([]);
      case "/api/v1/income/invoices":
        return page([
          { id: 41, state: "paid", invoice_no: "RE-PK-1" },
          { id: 42, state: "draft" },
        ]);
      case "/api/v1/income/invoices/41":
        return Response.json({
          id: 41,
          type: "invoice",
          invoice_no: number,
          state: "paid",
          paid_at_date: "2025-11-12",
          document_date: "2025-10-11",
          total_net: 100,
          total_vat: 19,
          total_gross: 119,
          outstanding_amount: "119.00",
          down_payment_total_gross: 0,
          customer: { id: 11, name: "Nordlicht GmbH" },
          line_items: [{ type_of: "position", vat_rate: "19 %", total_net: 100, total_vat: 19, total_gross: 119 }],
        });
      case "/api/v1/income/invoices/41/pdf":
        return pdfMissing ? new Response(null, { status: 404 }) : new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } });
      case "/api/v1/expense/vouchers":
        return page(expense ? [{ id: 71, state: "paid", voucher_no: "AUS-PK-1" }] : []);
      case "/api/v1/expense/vouchers/71":
        return Response.json({
          id: 71,
          type: "expense_voucher",
          voucher_no: "AUS-PK-1",
          state: "paid",
          document_date: "2025-11-06",
          amount: 58.85,
          provenance: "domestic",
          entertainment_reason: "Projektbesprechung",
          creditor: { id: 12, name: "Werkstatt Beispiel" },
          line_items: [
            { name: "Getränke", category: "Bewirtungskosten", amount: 13.96, vat_rate: "19%" },
            { name: "Speisen", category: "Bewirtungskosten", amount: 44.89, vat_rate: "7%" },
          ],
          documents: [{ id: 73, type: "document", uri: "https://beispiel.invalid/beleg.jpg" }],
        });
      case "/api/v1/expense/vouchers/71/pdf":
        return new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } });
      case "/api/v1/income/estimates":
        return page([]);
      case "/api/v1/banking/bank_connections":
        return page([{ id: 51, name: "Testkonto" }]);
      case "/api/v1/banking/bank_connections/51":
        return Response.json({ id: 51, name: "Testkonto", account_type: "bank", iban: "DE89 3704 0044 0532 0130 00" });
      case "/api/v1/banking/transactions":
        expect(url.searchParams.get("bank_connection_id")).toBe("51");
        return page([
          {
            id: 61,
            state: "cleared",
            value: 1293.61,
            currency: "EUR",
            bdate: "2025-11-24T00:00:00+01:00",
            valuta: "2025-11-24T00:00:00+01:00",
            bank_connection: { id: 51 },
            usage: "Beispiel",
            from: { name: "Musterkunde" },
            saldo: { value: 10346 },
          },
          {
            id: 62,
            state: "imported",
            value: -3.92,
            currency: "EUR",
            bdate: "2025-11-10T00:00:00+01:00",
            valuta: "2025-11-09T00:00:00+01:00",
            bank_connection: { id: 51 },
          },
        ]);
      default:
        return new Response(null, { status: 404 });
    }
  });
}
