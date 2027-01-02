import { readFileSync } from "node:fs";
import type { SevDocumentPos, SevdeskClient, SevInvoice } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const [fixture] = JSON.parse(
  readFileSync(new URL("../../../../../../packages/import/test-fixtures/sevdesk/buchhaltung-1.0/rechnungsvorlage-wkr.json", import.meta.url), "utf8"),
) as { invoice: SevInvoice; positions: SevDocumentPos[] }[];

// timeToPay darf laut OpenAPI von sevDesk (Model_Invoice, auch invoiceType WKR) leer sein
describe.skipIf(!testDatabaseUrl)("Zahlungsziel der Vorlagen aus sevDesk (Postgres, #2585)", () => {
  let sql: postgres.Sql;
  let importRecurring: typeof import("./sevdesk-vorlagen.ts").importSevdeskRecurringInvoices;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, payment_term_days)
      values (1, 'Test', 'Straße 1', '93047', 'Regensburg', 'test@example.com', '', '198/113/10010', 'DE123456789', 'BY', '', 21)`;
    await sql`insert into contacts (name, sevdesk_id) values ('Muster GmbH', 'K1')`;
    ({ importSevdeskRecurringInvoices: importRecurring } = await import("./sevdesk-vorlagen.ts"));
  }, 30_000);

  beforeEach(async () => {
    await sql`delete from sevdesk_recurring_templates`;
    await sql`delete from recurring_invoices`;
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function termAndHints(timeToPay: SevInvoice["timeToPay"], contactTerm: number | null) {
    await sql`update contacts set payment_term_days = ${contactTerm}`;
    const [run] = await sql`insert into lexoffice_imports (source, status, progress) values ('sevdesk', 'fertig', '{}') returning id`;
    const template = { ...fixture!.invoice, contact: { id: "K1", objectName: "Contact" }, timeToPay };
    const client = {
      recurringInvoices: async function* () {
        yield template;
      },
      invoicePositions: async () => fixture!.positions,
    } as unknown as SevdeskClient;
    const progress = { failed: [] } as unknown as LexofficeImportProgress;
    await importRecurring("test-user", run!.id, client, [], progress, new AbortController().signal);
    expect(progress.failed).toEqual([]);
    const [row] = await sql`select r.payment_term_days, s.hints from recurring_invoices r join sevdesk_recurring_templates s on s.recurring_id = r.id`;
    return { days: row!.payment_term_days, hints: (row!.hints as string[]).filter((h) => h.includes("Zahlungsziel")) };
  }

  it.each([
    { name: "ohne Ziel gilt das des Kunden", timeToPay: null, contactTerm: 45, days: 45 },
    { name: "ohne Ziel gilt auch „sofort fällig“ des Kunden", timeToPay: null, contactTerm: 0, days: 0 },
    { name: "ohne Ziel an Vorlage und Kunde gilt das der Firma", timeToPay: null, contactTerm: null, days: 21 },
    { name: "das Ziel der Vorlage geht vor", timeToPay: "14", contactTerm: 45, days: 14 },
    { name: "0 an der Vorlage bleibt sofort fällig", timeToPay: "0", contactTerm: 45, days: 0 },
  ])("$name", async ({ timeToPay, contactTerm, days }) => {
    expect(await termAndHints(timeToPay, contactTerm)).toEqual({ days, hints: [] });
  });

  it("nennt ein Ziel über 120 Tage und nimmt das des Kunden", async () => {
    expect(await termAndHints("150", 45)).toEqual({
      days: 45,
      hints: ["Zahlungsziel 150 Tage kennt Haben nicht; es gilt das des Kunden, sonst das der Firma."],
    });
  });
});
