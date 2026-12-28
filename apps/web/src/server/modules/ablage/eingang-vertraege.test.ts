import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/** Ablage der Eingangsdokumente (#1859): Ein ausgetauschter Vertrag behält, seit wann seine alte Datei in Haben ist */
describe.skipIf(!testDatabaseUrl)("Ablage der Eingangsdokumente: ausgetauschte Verträge (Postgres)", () => {
  let ablage: typeof import("./index.ts");
  let lauf: typeof import("./lauf.ts");
  let belege: typeof import("../belege/index.ts");
  let sql: postgres.Sql;
  let archiv: Empfaenger;
  const actor = "test-user";

  const ziel = (mehr: object = {}) => ({
    url: archiv.url,
    fileField: "datei",
    headerName: "",
    headerValue: "",
    fields: [{ name: "titel", value: "{art}|{nummer}|{kunde}|{dateiname}" }],
    file: "original" as const,
    linkTemplate: "https://archiv.example/dokumente/{id}",
    enabled: true,
    incoming: true,
    ...mehr,
  });

  const miete = {
    name: "Büromiete",
    supplierName: "Hafen Immobilien GmbH",
    supplierUstId: "",
    reference: "MV-1",
    payment: "bank" as const,
    amounts: [{ category: "miete" as const, taxRate: 1900 as const, net: 10_000, tax: 1_900 }],
    taxShown: true,
    note: "",
    recurrence: "P1M" as const,
    nextDate: "2026-08-31",
    endDate: null,
    dueDays: 3,
  };

  const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.7\n% ${text}\n%%EOF\n`);
  const gesendet = () => archiv.received.map((r) => r.files.datei!.name).sort();

  beforeAll(async () => {
    sql = await setupTestDb();
    ablage = await import("./index.ts");
    lauf = await import("./lauf.ts");
    belege = await import("../belege/index.ts");
    archiv = await empfaengerStarten({ status: 201, body: { id: "4711" } });
  }, 30_000);

  afterAll(async () => {
    await archiv?.close();
    await sql?.end();
  });

  beforeEach(async () => {
    archiv.received.length = 0;
    archiv.queue.length = 0;
    await leeren(sql)`truncate archive_deliveries, archive_target, postfach_documents, postfach_requests, recurring_documents, document_splits,
      document_amounts, documents, seals, audit_log, journal_lines, journal_entries, invoice_attachments, invoice_post_attachments, invoice_lines,
      invoices, invoice_number_counters, quote_attachments, quote_lines, quotes, quote_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
  });

  it("schickt den Vertrag aus einer Pause auch, wenn er vor dem Fortsetzen ausgetauscht wurde und ein Beleg ihn noch nutzt", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await ablage.saveArchiveTarget(actor, ziel({ enabled: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("erster"), filename: "erster.pdf" });
    await belege.runDueDauerbelege("2026-09-01");
    const [n] = await sql`select count(*)::int as n from documents where recurring_document_id = ${vorlage.id}`;
    expect(n!.n).toBeGreaterThan(0);
    await belege.updateDauerbeleg(actor, vorlage.id, { ...miete, nextDate: "2026-09-30" }, { bytes: pdf("zweiter"), filename: "zweiter.pdf" });
    await ablage.saveArchiveTarget(actor, ziel());
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["erster.pdf", "zweiter.pdf"]);
  });

  it("wiederholt den Fehlschlag eines Vertrags auch nach dem Austausch, solange ein Beleg ihn nutzt", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    archiv.queue.push({ status: 503 });
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("erster"), filename: "erster.pdf" });
    await vi.waitFor(async () => expect((await sql`select 1 from archive_deliveries where status = 'fehler'`).length).toBe(1), { timeout: 3_000 });
    await belege.runDueDauerbelege("2026-09-01");
    archiv.received.length = 0;
    await belege.updateDauerbeleg(actor, vorlage.id, { ...miete, nextDate: "2026-09-30" }, { bytes: pdf("zweiter"), filename: "zweiter.pdf" });
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["erster.pdf", "zweiter.pdf"]);
  });

  it("lässt einen Vertrag aus dem Bestand Bestand, wenn er nach einem Austausch zurückkehrt", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, { bytes: pdf("alt"), filename: "alt.pdf" });
    await belege.runDueDauerbelege("2026-09-01");
    await ablage.saveArchiveTarget(actor, ziel());
    const spaeter = { ...miete, nextDate: "2026-09-30" };
    await belege.updateDauerbeleg(actor, vorlage.id, spaeter, { bytes: pdf("neu"), filename: "neu.pdf" });
    await belege.updateDauerbeleg(actor, vorlage.id, spaeter, { bytes: pdf("alt"), filename: "alt.pdf" });
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).not.toContain("alt.pdf");
  });
});
