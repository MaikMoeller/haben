import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LexofficeImportProgress } from "../../db/schema.ts";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// Antworten in der Form der MOCO-API (project_recurring_expenses, projects, companies); Namen und Beträge erfunden
const KEY = "0123456789abcdef0123456789abcdef";
const expense = {
  start_date: "2026-01-01",
  finish_date: null,
  recur_next_date: "2030-01-01",
  period: "monthly",
  quantity: 1,
  unit: "Monat",
  currency: "EUR",
  billable: true,
  service_period_direction: "forward",
  project: { id: 11, name: "Betreuung" },
};
const EXPENSES = [
  { ...expense, id: 901, title: "Hosting", unit_price: 29, description: "<p>Server und Backup</p>" },
  { ...expense, id: 902, title: "Wartung", unit_price: 120 },
  { ...expense, id: 903, title: "Lizenz", unit_price: 10, period: "annual", project: { id: 12, name: "Shop" } },
  { ...expense, id: 904, title: "Altvertrag", unit_price: 5, finish_date: "2025-12-31" },
  { ...expense, id: 905, title: "Ausland", unit_price: 50, project: { id: 13, name: "Export" } },
];
const PROJECTS = [
  { id: 11, identifier: "P1", name: "Betreuung", currency: "EUR", customer: { id: 7, name: "Muster GmbH" } },
  { id: 12, identifier: "P2", name: "Shop", currency: "EUR", customer: { id: 8, name: "Unbekannt AG" } },
  { id: 13, identifier: "P3", name: "Export", currency: "EUR", customer: { id: 9, name: "Foreign Ltd" } },
];
const COMPANIES = [
  { id: 7, type: "customer", name: "Muster GmbH", customer_vat: { tax: 19, reverse_charge: false, intra_eu: false } },
  { id: 8, type: "customer", name: "Unbekannt AG", customer_vat: { tax: 19, reverse_charge: false, intra_eu: false } },
  { id: 9, type: "customer", name: "Foreign Ltd", customer_vat: { tax: 0, reverse_charge: true, intra_eu: true } },
];

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe.skipIf(!testDatabaseUrl)("Wiederkehrende Zusatzleistungen aus MOCO (Postgres)", () => {
  let sql: postgres.Sql;
  let vorlagen: typeof import("./moco-vorlagen.ts");
  let importPkg: typeof import("@haben/import");
  let importId: string;
  const paths: string[] = [];
  const actor = "test-user";

  const client = (status = 200) =>
    importPkg.createMocoClient({
      domain: "firma",
      apiKey: KEY,
      minIntervalMs: 0,
      maxRetries: 0,
      sleep: async () => {},
      fetch: (async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        const path = url.pathname.replace(/^\/api\/v1/, "") + url.search;
        paths.push(path);
        if (status !== 200) return new Response("", { status });
        if (path === "/recurring_expenses") return json(EXPENSES);
        if (path === "/projects?include_archived=true&ids=11,12,13") return json(PROJECTS);
        if (path === "/companies?include_archived=true&ids=7,8,9") return json(COMPANIES);
        throw new Error(`unerwartet: ${path}`);
      }) as typeof fetch,
    });

  const run = async (status?: number) => {
    const progress = { failed: [] } as unknown as LexofficeImportProgress;
    await vorlagen.importMocoRecurring(actor, importId, client(status), progress, () => false);
    return progress;
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    vorlagen = await import("./moco-vorlagen.ts");
    importPkg = await import("@haben/import");
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
      'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03', 21)`;
    await sql`select set_config('haben.actor', 'test', false)`;
    await sql`insert into contacts (name, is_customer, moco_id) values ('Muster GmbH', true, '7'), ('Foreign Ltd', true, '9')`;
    const [row] = await sql`insert into lexoffice_imports (source, status, progress) values ('moco', 'fertig', '{}') returning id`;
    importId = row!.id as string;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("legt je Projekt eine pausierte Vorlage mit allen Zusatzleistungen an und nennt, was nicht geht", async () => {
    const progress = await run();
    expect(progress.mocoRecurring).toEqual({ imported: 1, known: 0, ended: 1 });
    expect(progress.failed.map((f) => [f.number, f.message])).toEqual([
      ["Shop (P2)", expect.stringContaining("Kunde des Projekts ist nicht übernommen")],
      ["Export (P3)", expect.stringContaining("Reverse Charge")],
    ]);
    const rows = await sql`select r.name, r.active, r.mode, r.send_by_mail, r.recurrence, r.next_date::text as next_date,
      r.service_period, r.payment_term_days, r.lines, c.name as kunde
      from recurring_invoices r join contacts c on c.id = r.contact_id`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Betreuung (P1)",
      active: false,
      mode: "entwurf",
      send_by_mail: false,
      recurrence: "P1M",
      next_date: "2030-01-01",
      service_period: "laufend",
      payment_term_days: 21,
      kunde: "Muster GmbH",
    });
    expect(rows[0]!.lines).toMatchObject([
      { description: "Hosting", detail: "Server und Backup", unit: "Monat", unitPrice: 2900, taxRate: 1900 },
      { description: "Wartung", unitPrice: 12_000, taxRate: 1900 },
    ]);
    const links = await sql`select moco_id, recurring_id is not null as linked, hints from moco_recurring_templates order by moco_id`;
    expect(links.map((l) => [l.moco_id, l.linked])).toEqual([
      ["901", true],
      ["902", true],
    ]);
    expect(links[0]!.hints).toEqual(expect.arrayContaining([expect.stringContaining("Leistungszeitraum aus MOCO")]));
  });

  it("legt beim zweiten Lauf nichts doppelt an, auch nicht nach dem Löschen in Haben", async () => {
    await sql`delete from recurring_invoices`;
    const progress = await run();
    expect(progress.mocoRecurring).toMatchObject({ imported: 0, known: 2 });
    expect(await sql`select count(*)::int as n from recurring_invoices`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from moco_recurring_templates where recurring_id is null`).toEqual([{ n: 2 }]);
  });

  it.each([0, 45])("nimmt das eigene Zahlungsziel des Kunden (%i Tage) statt das der Firma (#2585)", async (tage) => {
    await sql`delete from moco_recurring_templates`;
    await sql`delete from recurring_invoices`;
    await sql`update contacts set payment_term_days = ${tage} where moco_id = '7'`;
    await run();
    expect(await sql`select payment_term_days from recurring_invoices`).toEqual([{ payment_term_days: tage }]);
  });

  it("nennt einen Schlüssel ohne Rechte an Projekten als offenen Punkt, statt den Abruf abzubrechen", async () => {
    const progress = await run(403);
    expect(progress.failed).toEqual([{ lexofficeId: "moco/recurring_expenses", number: "Wiederkehrende Zusatzleistungen", message: expect.any(String) }]);
  });
});
