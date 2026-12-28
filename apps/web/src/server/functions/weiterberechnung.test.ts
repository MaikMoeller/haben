import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mitKontierung } from "../modules/belege/test-kontierung.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

vi.mock("@tanstack/react-start", async (orig) => {
  const chain = {
    middleware: () => chain,
    validator: () => chain,
    inputValidator: () => chain,
    server: () => chain,
    client: () => chain,
    handler: (h: unknown) => h,
  };
  return { ...(await orig<object>()), createServerFn: () => chain };
});

// biome-ignore lint/suspicious/noExplicitAny: Stichproben
type Fn = (a: { data: unknown; context: unknown }) => Promise<any>;
const als = (role: string) => ({ user: { id: `${role}-user`, role, name: "V" } });
const ACTOR = "test-user";
const HEUTE = "2026-10-05";

/* Was die Seiten von Beleg und Rechnung zu Weiterberechnungen bekommen (#1519). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Weiterberechnungen an Beleg und Rechnung (Postgres, #1519)", () => {
  let sql: postgres.Sql;
  let documentId: string;
  let invoiceId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    const documents = await import("../modules/belege/documents.ts");
    const recharges = await import("../modules/weiterberechnung/index.ts");
    await leeren(sql)`truncate document_recharges, document_cancellations, journal_lines, journal_entries, document_amounts, documents,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03')`;
    const [kunde] = await sql<{ id: string }[]>`insert into contacts (name, strasse, plz, ort, land, is_customer)
      values ('Nordwerk Software GmbH', 'Hafenstraße 5', '20457', 'Hamburg', 'DE', true) returning id`;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 1, 19]);
    documentId = (await documents.uploadDocument(ACTOR, { bytes, filename: "beleg.jpg" })).id;
    await documents.updateDocument(
      ACTOR,
      documentId,
      mitKontierung({
        supplierName: "Netzbedarf Vogel GmbH",
        supplierUstId: "",
        invoiceNumber: "NV-118",
        documentDate: "2026-09-15",
        dueDate: null,
        category: "software",
        payment: "bank",
        note: "",
        privateShare: 0,
        reverseCharge: null,
        asset: null,
        amounts: [{ taxRate: 1900, net: 9_000, tax: 1_710 }],
      }),
    );
    await documents.bookDocument(ACTOR, documentId);
    const id = await recharges.createRecharge(ACTOR, documentId, {
      contactId: kunde!.id,
      description: "Access Point",
      quantity: 1000,
      unit: "Stk.",
      costCents: 3_137,
      unitPriceCents: 4_500,
    });
    invoiceId = (await recharges.billRecharges(ACTOR, { contactId: kunde!.id, rechargeIds: [id] }, HEUTE)).invoiceId;
  }, 60_000);

  afterAll(async () => void (await sql?.end()));

  it("„vertrieb“ bekommt am Entwurf weder Lieferant noch Kostenanteil", async () => {
    const { getInvoiceDetail } = await import("./invoices.ts");
    const rechnung = (role: string) => (getInvoiceDetail as unknown as Fn)({ data: invoiceId, context: als(role) });
    const detail = await rechnung("vertrieb");
    expect(detail.recharges).toEqual([]);
    expect(JSON.stringify(detail)).not.toMatch(/Netzbedarf|NV-118|"costCents":3137/);
    expect((await rechnung("inhaber")).recharges).toMatchObject([{ supplierName: "Netzbedarf Vogel GmbH", costCents: 3_137 }]);
  });

  it("der neu erfasste Beleg nennt, was aus dem stornierten schon auf einer Rechnung steht", async () => {
    const cancellation = await import("../modules/belege/cancellation.ts");
    const { bookDocument } = await import("../modules/belege/documents.ts");
    await cancellation.cancelDocument(ACTOR, documentId, {}, HEUTE);
    const neu = await cancellation.reenterDocument(ACTOR, documentId);
    await bookDocument(ACTOR, neu);
    const { getDocumentDetail } = await import("./documents.ts");
    const detail = await (getDocumentDetail as unknown as Fn)({ data: neu, context: als("inhaber") });
    expect(detail.weiterberechnung.fromReplaced).toMatchObject([{ documentId, invoiceId }]);
  });
});
