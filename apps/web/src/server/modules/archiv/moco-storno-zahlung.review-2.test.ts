import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

// TDD-Review #2389, Runde 2, Gegenprobe: Ein MOCO-Stornopaar mit Zahlung gilt nicht als reines Storno (STORNO_PAIRS). Form wie moco.test.ts, Namen und Beträge erfunden.
const KEY = "0123456789abcdef0123456789abcdef";
const PDF = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);

const base = { currency: "EUR", tax: 19, customer_id: 7, recipient_address: "Muster GmbH", reversed: false, reversal: false };
const INVOICES = [
  // Bezahlt, dann storniert: Die Zahlung bleibt sichtbar (Erstattung), das Paar ist kein reines Stornopaar
  { ...base, id: 301, identifier: "RE-20", date: "2025-03-01", status: "ignored", reversed: true, reversal_invoice_id: 302, net_total: 100, gross_total: 119 },
  {
    ...base,
    id: 302,
    identifier: "RE-21",
    date: "2025-04-01",
    status: "ignored",
    reversal: true,
    reversed_invoice_id: 301,
    net_total: -100,
    gross_total: -119,
  },
];
const PAYMENTS = [{ id: 11, date: "2025-03-10", paid_total: 119, invoice: { id: 301 } }];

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

describe.skipIf(!testDatabaseUrl)("TDD-Review #2389, Runde 2: MOCO-Storno mit Zahlung (Postgres)", () => {
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    const moco = await import("./moco.ts");
    const importPkg = await import("@haben/import");
    moco.setMocoClientFactory((o) => importPkg.createMocoClient({ ...o, fetch: fakeMoco, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await moco.saveMocoKey(actor, { domain: "firma", apiKey: KEY });
    await moco.startMocoImport(actor, { wait: true });
    expect((await moco.latestMocoImport())!.progress).toMatchObject({ imported: 2, failed: [] });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("behält die Zahlung an einer bezahlten und dann stornierten Rechnung, statt das Paar als reines Storno zu glätten", async () => {
    const { db, schema } = await import("../../db/index.ts");
    const { effectivePayment } = await import("../auswertungen/payment-history.ts");
    const { eq } = await import("drizzle-orm");
    const [row] = await db
      .select({ payment: effectivePayment("lexoffice_vouchers") })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.lexofficeId, "moco/invoice/301"));
    expect(row!.payment?.history).not.toBe("storno");
    expect(row!.payment?.items).toEqual([expect.objectContaining({ type: "storniert", date: "2025-03-10", amount: 11_900 })]);
  });
});
