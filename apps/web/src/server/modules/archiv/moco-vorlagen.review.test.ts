import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Review #2669: ein gleichzeitiger Lauf übernimmt eine Zusatzleistung des Projekts, nachdem dieser Lauf die bekannten gelesen hat
const expense = {
  start_date: "2026-01-01",
  finish_date: null,
  recur_next_date: "2030-01-01",
  period: "monthly",
  quantity: 1,
  unit: "Monat",
  currency: "EUR",
  billable: true,
  service_period_direction: "none",
  project: { id: 11, name: "Betreuung" },
};
const EXPENSES = [
  { ...expense, id: 901, title: "Hosting", unit_price: 29 },
  { ...expense, id: 902, title: "Wartung", unit_price: 120 },
];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe.skipIf(!testDatabaseUrl)("Review #2669: Zusatzleistungen aus MOCO bei gleichzeitigem Lauf (Postgres)", () => {
  let sql: postgres.Sql;
  let importId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
      'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03', 21)`;
    await sql`select set_config('haben.actor', 'test', false)`;
    await sql`insert into contacts (name, is_customer, moco_id) values ('Muster GmbH', true, '7')`;
    const [row] = await sql`insert into lexoffice_imports (source, status, progress) values ('moco', 'fertig', '{}') returning id`;
    importId = row!.id as string;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("legt keine Vorlage an, wenn ein Teil der Zusatzleistungen gerade von einem anderen Lauf übernommen wurde", async () => {
    const { importMocoRecurring } = await import("./moco-vorlagen.ts");
    const { createMocoClient } = await import("@haben/import");
    const client = createMocoClient({
      domain: "firma",
      apiKey: "0123456789abcdef0123456789abcdef",
      minIntervalMs: 0,
      maxRetries: 0,
      sleep: async () => {},
      fetch: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api\/v1/, "") + url.search;
        if (path === "/recurring_expenses") return json(EXPENSES);
        if (path.startsWith("/projects")) {
          // der andere Lauf: 902 ist jetzt übernommen
          // eigene Transaktion mit Akteur: der Pool nimmt sonst eine Verbindung ohne haben.actor
          await sql.begin(async (tx) => {
            await tx`select set_config('haben.actor', 'test', true)`;
            await tx`insert into moco_recurring_templates (moco_id, import_id, hints, raw) values ('902', ${importId}, '[]', '{}')`;
          });
          return json([{ id: 11, identifier: "P1", name: "Betreuung", currency: "EUR", customer: { id: 7, name: "Muster GmbH" } }]);
        }
        if (path.startsWith("/companies"))
          return json([{ id: 7, type: "customer", name: "Muster GmbH", customer_vat: { tax: 19, reverse_charge: false, intra_eu: false } }]);
        throw new Error(`unerwartet: ${path}`);
      }) as typeof fetch,
    });
    const progress = { failed: [] } as unknown as LexofficeImportProgress;
    await importMocoRecurring("test-user", importId, client, progress, () => false);
    expect(await sql`select count(*)::int as n from recurring_invoices`).toEqual([{ n: 0 }]);
    expect(await sql`select moco_id from moco_recurring_templates order by moco_id`).toEqual([{ moco_id: "902" }]);
    expect(progress.failed.map((f) => f.message)).toEqual([expect.stringContaining("gerade übernommen")]);
  }, 30_000);
});
