import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/* Ratenzahlung (#4065) in den offenen Posten: je offene Rate ein Posten zu ihrem Termin, die Summe bleibt der offene Betrag */
describe.skipIf(!testDatabaseUrl)("Raten in den offenen Posten (Postgres, #4065)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("../rechnungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let reports: typeof import("./reports.ts");
  let kunden: typeof import("./kunden.ts");
  let konto: string;
  const ids: Record<"raten" | "normal", string> = { raten: "", normal: "" };
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("../rechnungen/index.ts");
    bank = await import("../bank/index.ts");
    reports = await import("./reports.ts");
    kunden = await import("./kunden.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function rechnung() {
    const draft = await rechnungen.createDraft(actor, {
      contactId: null,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: "2026-09-01",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    } as never);
    const [kunde] = await sql<{ id: string }[]>`select id from contacts limit 1`;
    await sql`update invoices set contact_id = ${kunde!.id} where id = ${draft.id}`;
    return (await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
  }

  const zahlung = (invoiceId: string, amount: number, bookingDate: string) =>
    bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto,
      bookingDate,
      amount,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: "Zahlung",
      ziel: { kind: "invoice", invoiceId },
    });

  beforeEach(async () => {
    await leeren(sql)`truncate installment_plans, write_offs, allocations, bank_manual_entries, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, documents, vat_returns, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    await sql`insert into contacts (name, strasse, plz, ort, land) values ('Nordwerk Software GmbH', 'Hafenstraße 5', '20457', 'Hamburg', 'DE')`;
    konto = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE89370400440532013000" })).id;
    ids.raten = await rechnung();
    ids.normal = await rechnung();
    await rechnungen.ratenzahlungVereinbaren(
      actor,
      {
        invoiceId: ids.raten,
        installments: [
          { dueDate: "2026-11-02", amount: 50_000 },
          { dueDate: "2026-12-01", amount: 50_000 },
          { dueDate: "2027-01-04", amount: 19_000 },
        ],
      },
      "2026-10-15",
    );
  }, 30_000);

  it("führt je offene Rate einen Posten; überfällig ist nur, was an Raten fehlt", async () => {
    await zahlung(ids.raten, 20_000, "2026-10-30");
    const offen = await reports.openPositions("2026-12-02");

    expect(offen.receivables.map((p) => ({ id: p.id, dueDate: p.dueDate, gross: p.gross, open: p.open, tage: p.daysOverdue, rate: p.rate }))).toEqual([
      { id: ids.normal, dueDate: "2026-09-15", gross: 119_000, open: 119_000, tage: 78, rate: undefined },
      { id: ids.raten, dueDate: "2026-11-02", gross: 50_000, open: 30_000, tage: 30, rate: { nr: 1, von: 3 } },
      { id: ids.raten, dueDate: "2026-12-01", gross: 50_000, open: 50_000, tage: 1, rate: { nr: 2, von: 3 } },
      { id: ids.raten, dueDate: "2027-01-04", gross: 19_000, open: 19_000, tage: -33, rate: { nr: 3, von: 3 } },
    ]);
    expect(offen).toMatchObject({ receivablesTotal: 119_000 + 99_000, receivablesOverdue: 119_000 + 80_000 });
  });

  it("rechnet zum Stichtag vor der Vereinbarung mit der Fälligkeit der Rechnung", async () => {
    const { receivables } = await reports.openPositions("2026-09-30", { bis: "2026-09-30" });
    expect(receivables.map((p) => [p.dueDate, p.open, p.rate])).toEqual([
      ["2026-09-15", 119_000, undefined],
      ["2026-09-15", 119_000, undefined],
    ]);
  });

  it("zählt für die Zahlungsdauer des Kunden nicht: Die Raten sind vereinbart, nicht verspätet", async () => {
    await zahlung(ids.raten, 119_000, "2026-12-20");
    await zahlung(ids.normal, 119_000, "2026-09-20");
    const dauern = await kunden.zahlungsdauern([{ id: ids.raten }, { id: ids.normal }]);
    expect([...dauern.keys()]).toEqual([ids.normal]);
  });
});
