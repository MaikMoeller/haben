import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/* Mahnung über die API bei einer Ratenzahlung (#4065): Die gemeldete Stufe lässt sich mahnen; ein wartender Eingang hält auf */
describe.skipIf(!testDatabaseUrl)("Mahnung über die API bei einer Ratenzahlung (Postgres, #4065)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let sql: postgres.Sql;
  let bearer: string;
  let id: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.HABEN_SCHEDULER = "off";
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber') on conflict do nothing`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const am = (tag: string) => vi.setSystemTime(new Date(`${tag}T10:00:00Z`));

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-01T10:00:00Z") });
    await leeren(sql)`truncate seals, audit_log, audit_chain, webhook_deliveries, webhooks, mcp_calls, mcp_tokens, mail_log, mail_settings, installment_plans,
      dunnings, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, kontenrahmen, dunning)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 'SKR03', '{"baseRate": 127, "fees": {"1": 0, "2": 500, "3": 1000}, "deadlineDays": 10}')`;
    await mcp.setMcpEnabled(actor, true);
    const [kunde] = await sql<{ id: string }[]>`insert into contacts (name, strasse, plz, ort, land)
      values ('Erika Mustermann', 'Hafenstraße 5', '20457', 'Hamburg', 'DE') returning id`;
    const input = rechnungen.draftSchema.parse({
      contactId: kunde!.id,
      issueDate: "2026-09-01",
      serviceFrom: "2026-09-01",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      taxTreatment: "regulaer",
      priceMode: "netto",
      lines: [{ description: "Abo September", quantity: 1000, unit: "Monat", unitPrice: 3_000, taxRate: 1900 }],
    });
    // 35,70 € brutto, fällig am 15.09.2026
    const draft = (await rechnungen.createDraftForReference(actor, input, { externalSource: "abo", externalId: "1" })).invoice;
    id = (await rechnungen.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
    bearer = (
      await mcp.createMcpToken({ name: "Abo", days: 365, scopes: ["rechnungen:mahnen", "uebersicht:lesen"] as never, finalizeSource: "abo" }, new Date(), actor)
    ).token;
  }, 120_000);

  const vereinbaren = () =>
    rechnungen.ratenzahlungVereinbaren(
      actor,
      { invoiceId: id, installments: ["2026-11-02", "2026-12-01", "2027-01-04"].map((dueDate) => ({ dueDate, amount: 1_190 })) },
      "2026-10-15",
    );
  const mahnungen = (body?: unknown) =>
    api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1/rechnungen/${id}/mahnungen`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${bearer}`, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );

  it("mahnt nach dem Aufheben in der Stufe, die der Mahnstand als nächste nennt", async () => {
    am("2026-09-20");
    expect(await (await mahnungen({ level: 1 })).json()).toMatchObject({ gemahnt: true });
    am("2026-10-05");
    expect(await (await mahnungen({ level: 2 })).json()).toMatchObject({ gemahnt: true });
    await vereinbaren();
    am("2026-11-10");
    expect(await (await mahnungen({ level: 1 })).json()).toMatchObject({ gemahnt: true, open: 1_190 });
    await rechnungen.ratenzahlungAufheben(actor, id, "2026-11-20");

    am("2026-11-25");
    const { nextLevel, waiting } = await (await mahnungen()).json();
    expect(waiting).toBe(false);
    // Ein Dienst mahnt genau in dieser Stufe; käme die alte Mahnung zurück, bliebe er für immer hier stehen
    expect(await (await mahnungen({ level: nextLevel })).json()).toMatchObject({ gemahnt: true, date: "2026-11-25", open: 3_570 });
  });

  it("schickt nach dem Aufheben keine frühere Stufe mehr, auch wenn sie die neueste Mahnung ist", async () => {
    am("2026-09-20");
    await mahnungen({ level: 1 });
    am("2026-10-05");
    await mahnungen({ level: 2 });
    await vereinbaren();
    am("2026-11-10");
    // Während der Ratenzahlung zählen die Mahnungen von vorher nicht: Die Erinnerung zur ersten Rate scheitert erst am fehlenden Mailversand
    const ohneZugang = await mahnungen({ level: 1, senden: true });
    expect(ohneZugang.status).toBe(422);
    expect(JSON.stringify(await ohneZugang.json())).toContain("kein E-Mail-Zugang eingerichtet");
    expect(await (await mahnungen({ level: 1 })).json()).toMatchObject({ gemahnt: true, open: 1_190 });
    await rechnungen.ratenzahlungAufheben(actor, id, "2026-11-12");

    am("2026-11-15");
    expect(await (await mahnungen()).json()).toMatchObject({ nextLevel: 3 });
    const antwort = await mahnungen({ level: 1, senden: true });
    expect(antwort.status).toBe(422);
    expect(JSON.stringify(await antwort.json())).toContain("Zu dieser Rechnung gibt es schon die 1. Mahnung; eine frühere Stufe geht nicht mehr hinaus.");
  });

  it("mahnt nicht, solange ein Eingang über alle fehlenden Raten im Bankabgleich wartet", async () => {
    await vereinbaren();
    const [konto] = await sql`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE89370400440532013000') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, added, skipped)
      values (${konto!.id}, 'a.csv', ${"a".repeat(64)}, 'camt', '2026-12-08', '2026-12-08', 1, 0) returning id`;
    // Zwei Raten auf einmal, ohne Rechnungsnummer: weder eine Rate (11,90 €) noch der ganze offene Betrag (35,70 €)
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto!.id}, ${imp!.id}, '2026-12-08', 2_380, 'Mustermann', 'Raten', 'a')`;
    am("2026-12-10");
    const antwort = await mahnungen({ level: 1 });
    expect(antwort.status).toBe(422);
    expect(await sql`select id from dunnings`).toEqual([]);
  });
});
