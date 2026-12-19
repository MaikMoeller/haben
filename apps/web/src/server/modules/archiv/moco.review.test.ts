import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// TDD-Review #2389: Stichtag bei Storno nach dem Stichtag und Steuerart aus vat. Form wie moco.test.ts, Namen und Beträge erfunden.
const KEY = "0123456789abcdef0123456789abcdef";
const PDF = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

const base = { currency: "EUR", tax: 19, customer_id: 7, recipient_address: "Muster GmbH", reversed: false, reversal: false };
const INVOICES = [
  // Am 31.12.2025 offen, erst am 15.01.2026 storniert: am Stichtag eine Forderung
  {
    ...base,
    id: 201,
    identifier: "RE-10",
    date: "2025-12-10",
    due_date: "2025-12-24",
    status: "ignored",
    reversed: true,
    reversal_invoice_id: 202,
    net_total: 100,
    gross_total: 119,
  },
  {
    ...base,
    id: 202,
    identifier: "RE-11",
    date: "2026-01-15",
    status: "ignored",
    reversal: true,
    reversed_invoice_id: 201,
    net_total: -100,
    gross_total: -119,
  },
  // Vor dem Stichtag storniert: kein offener Posten
  { ...base, id: 203, identifier: "RE-12", date: "2025-11-01", status: "ignored", reversed: true, reversal_invoice_id: 204, net_total: 50, gross_total: 59.5 },
  {
    ...base,
    id: 204,
    identifier: "RE-13",
    date: "2025-11-05",
    status: "ignored",
    reversal: true,
    reversed_invoice_id: 203,
    net_total: -50,
    gross_total: -59.5,
  },
  // Reverse Charge an einen Kunden in der EU, bezahlt
  {
    ...base,
    id: 205,
    identifier: "RE-14",
    date: "2025-10-01",
    status: "paid",
    tax: 0,
    vat: { tax: 0, reverse_charge: true, intra_eu: true },
    net_total: 500,
    gross_total: 500,
  },
  // Reguläre Inlandsrechnung, bezahlt (stornierte RE-10/RE-12/RE-13 zählen seit #2705 nicht mehr im Abgleich)
  {
    ...base,
    id: 206,
    identifier: "RE-15",
    date: "2025-10-15",
    status: "paid",
    net_total: 200,
    gross_total: 238,
  },
];
const PAYMENTS = [
  { id: 1, date: "2025-10-10", paid_total: 500, invoice: { id: 205 } },
  { id: 2, date: "2025-10-20", paid_total: 238, invoice: { id: 206 } },
];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

const fakeMoco = (async (input: RequestInfo | URL) => {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/api\/v1/, "") + url.search;
  if (/^\/invoices\/\d+\.pdf$/.test(path)) return new Response(PDF(path), { headers: { "content-type": "application/pdf" } });
  switch (path) {
    case "/session":
      return json({ id: 1 });
    case "/companies?include_archived=true":
      return json([{ id: 7, type: "customer", name: "Muster GmbH", address: "" }]);
    case "/contacts/people":
    case "/offers":
    case "/recurring_expenses":
      return json([]);
    case "/invoices/payments":
      return json(PAYMENTS);
    case "/invoices":
      return json(INVOICES);
  }
  return new Response("", { status: 404 });
}) as typeof fetch;

describe.skipIf(!testDatabaseUrl)("TDD-Review #2389: MOCO (Postgres)", () => {
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    const moco = await import("./moco.ts");
    const importPkg = await import("@haben/import");
    moco.setMocoClientFactory((o) => importPkg.createMocoClient({ ...o, fetch: fakeMoco, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await moco.saveMocoKey(actor, { domain: "firma", apiKey: KEY });
    await moco.startMocoImport(actor, { wait: true });
    expect((await moco.latestMocoImport())!.progress).toMatchObject({ imported: 6, failed: [] });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("führt eine Rechnung, die erst nach dem Stichtag storniert wurde, am Stichtag als offenen Posten", async () => {
    const { openLegacyItems } = await import("./legacy-open.ts");
    const items = (await openLegacyItems("2025-12-31")).filter((i) => i.source === "moco");
    expect(items).toContainEqual(expect.objectContaining({ number: "RE-10", open: 11_900 }));
    // Vor dem Stichtag storniert: bleibt draußen
    expect(items.map((i) => i.number)).not.toContain("RE-12");
  });

  it("führt stornierte Rechnung und Storno im Gesamtumsatz nicht als ungeklärten Zahlungsstand, in keinem Jahr", async () => {
    const { db } = await import("../../db/index.ts");
    const { legacyTurnoverItems } = await import("../auswertungen/gesamtumsatz-altbestand.ts");
    for (const year of [2025, 2027]) {
      const unklar = (await legacyTurnoverItems(year, db)).filter((i) => ["RE-10", "RE-11", "RE-12", "RE-13"].includes(i.label));
      expect(unklar.map((i) => `${year} ${i.label}: ${i.uncertainty}`)).toEqual([]);
    }
  });

  it("ordnet die Steuerart nach vat ein: Reverse Charge oder EU unbekannt (moco:eu), sonst regulär", async () => {
    const { reconciliation } = await import("./umzug-abgleich.ts");
    const year = (await reconciliation()).years.find((y) => y.year === 2025) as { taxTypes: { taxType: string; count: number }[] } | undefined;
    expect(year?.taxTypes).toEqual(expect.arrayContaining([{ taxType: "moco:eu", count: 1 }]));
    expect(year?.taxTypes.find((t) => t.taxType === "net")?.count).toBe(1);
  });
});
