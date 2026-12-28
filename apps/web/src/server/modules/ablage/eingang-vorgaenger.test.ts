import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { empfaengerStarten, type Empfaenger } from "./test-empfaenger.ts";

/** Ablage der Eingangsdokumente (#1859): Ein ausgetauschter Vertrag behält, seit wann seine alte Datei in Haben ist */
describe.skipIf(!testDatabaseUrl)("Ablage der Eingangsdokumente: Vorgänger eines Vertrags (Postgres)", () => {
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

  const spaeter = { ...miete, nextDate: "2026-09-30" };
  const datei = (name: string) => ({ bytes: pdf(name), filename: `${name}.pdf` });

  it("lässt einen Bestandsvertrag mit Zeitpunkt auch ohne Beleg Bestand, wenn er zurückkehrt", async () => {
    await ablage.saveArchiveTarget(actor, ziel({ incoming: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, datei("alt"));
    await ablage.saveArchiveTarget(actor, ziel());
    await belege.updateDauerbeleg(actor, vorlage.id, spaeter, datei("neu"));
    await belege.updateDauerbeleg(actor, vorlage.id, spaeter, datei("alt"));
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).not.toContain("alt.pdf");
  });

  it("schickt einen ausgetauschten, nirgends mehr genutzten Vertrag nicht und meldet keinen Fehlschlag", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await ablage.saveArchiveTarget(actor, ziel({ enabled: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, datei("a"));
    await belege.updateDauerbeleg(actor, vorlage.id, spaeter, datei("b"));
    await ablage.saveArchiveTarget(actor, ziel());
    expect(await lauf.deliverDocuments(actor, true)).toEqual({ uebertragen: 1, fehler: 0 });
    expect(gesendet()).toEqual(["b.pdf"]);
  });

  it("schickt nach mehreren Wechseln jede noch genutzte Datei einmal", async () => {
    await ablage.saveArchiveTarget(actor, ziel());
    await ablage.saveArchiveTarget(actor, ziel({ enabled: false }));
    const vorlage = await belege.createDauerbeleg(actor, miete, datei("a"));
    await belege.runDueDauerbelege("2026-09-01");
    for (const name of ["b", "a", "b"]) await belege.updateDauerbeleg(actor, vorlage.id, spaeter, datei(name));
    await ablage.saveArchiveTarget(actor, ziel());
    await lauf.deliverDocuments(actor, true);
    await lauf.deliverDocuments(actor, true);
    expect(gesendet()).toEqual(["a.pdf", "b.pdf"]);
  });
});
