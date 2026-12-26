import type postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

// Führt den registrierten Handler aus, ohne HTTP-Laufzeit (wie delivery-notes-detail.test.ts)
vi.mock("@tanstack/react-start", () => {
  const chain = { middleware: () => chain, validator: () => chain, handler: (h: unknown) => h };
  return { createServerFn: () => chain };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));

let sql: postgres.Sql;
let detail: (aufruf: { data: string; context: { user: { role: string } } }) => Promise<Record<string, unknown>>;

beforeAll(async () => {
  if (!testDatabaseUrl) return;
  sql = await setupTestDb();
  await leeren(sql)`truncate documents, company cascade`;
  await sql`insert into company (id, name, kontenrahmen) values (1, 'Testfirma', 'SKR03')`;
  // Das Laden dauert unter Last Sekunden, deshalb nicht im ersten Test
  detail = (await import("./documents.ts")).getDocumentDetail as unknown as typeof detail;
}, 30_000);

afterAll(async () => {
  await sql?.end();
});

it.skipIf(!testDatabaseUrl).each([
  ["zugferd", { buyerOrderReference: "4500012345", despatchAdviceReference: "LS-0815" }],
  ["xrechnung", { buyerOrderReference: "4500012345", despatchAdviceReference: "LS-0815" }],
  ["ki", { buyerOrderReference: "", despatchAdviceReference: "" }],
])("die Belegseite bekommt Bestell- und Lieferscheinnummer nur aus einer E-Rechnung: %s (#3498)", async (herkunft, erwartet) => {
  const gelesen = { buyerOrderReference: "4500012345", sellerOrderReference: "AN-1", despatchAdviceReference: "LS-0815" };
  const [beleg] = await sql<{ id: string }[]>`
    insert into documents (sha256, filename, mime_type, size, extracted_by, extraction_status, extraction)
    values (${`ref-${herkunft}`}, 'r.xml', 'application/xml', 1, ${herkunft}, 'fertig', ${JSON.stringify(gelesen)}::text::jsonb) returning id`;
  const seite = await detail({ data: beleg!.id, context: { user: { role: "inhaber" } } });
  expect(seite.referenzen).toEqual(erwartet);
  // Die übrige Rohantwort bleibt auf dem Server
  expect(JSON.stringify(seite)).not.toContain("AN-1");
});

it.skipIf(!testDatabaseUrl)("die Belegseite zeigt dieselben bereinigten Nummern wie die REST-API (#3498)", async () => {
  const gelesen = { buyerOrderReference: "\u202ePO\n77\u00a0", despatchAdviceReference: "9".repeat(5_000) };
  const [beleg] = await sql<{ id: string }[]>`
    insert into documents (sha256, filename, mime_type, size, extracted_by, extraction_status, extraction)
    values ('ref-bereinigt', 'r.xml', 'application/xml', 1, 'xrechnung', 'fertig', ${JSON.stringify(gelesen)}::text::jsonb) returning id`;
  const seite = await detail({ data: beleg!.id, context: { user: { role: "inhaber" } } });
  expect(seite.referenzen).toEqual({ buyerOrderReference: "PO 77", despatchAdviceReference: "9".repeat(100) });
});
