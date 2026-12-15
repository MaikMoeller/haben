import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Ein von Hand eingetragener Umsatz (#1867) bezahlt Rechnung und Beleg wie ein importierter: Zuordnung, Buchung gegen das
 * Bankkonto und bei Ist-Versteuerung die Umsatzsteuer im Monat der Zahlung (§ 13 Abs. 1 Nr. 1 Buchst. b UStG), bei Soll im
 * Monat der Leistung; in der EÜR am Tag der Zahlung. SKR03 und SKR04, Ist und Soll; beim Zahlungsdienstleister (#2914) gegen
 * sein Verrechnungskonto.
 */

const SKR03 = { bank: "1200", ust: "1776", vorsteuer: "1576", erloes: "8400", buero: "4930" };
const SKR04 = { bank: "1800", ust: "3806", vorsteuer: "1406", erloes: "4400", buero: "6815" };

/** Bankkonto in allen vier Fällen; der Zahlungsdienstleister (#2914) bucht gegen sein Verrechnungskonto, je Rahmen einmal */
const FAELLE = [
  { kontenrahmen: "SKR03", versteuerung: "ist", art: "bank", konten: SKR03 },
  { kontenrahmen: "SKR03", versteuerung: "soll", art: "bank", konten: SKR03 },
  { kontenrahmen: "SKR04", versteuerung: "ist", art: "bank", konten: SKR04 },
  { kontenrahmen: "SKR04", versteuerung: "soll", art: "bank", konten: SKR04 },
  { kontenrahmen: "SKR03", versteuerung: "ist", art: "dienstleister", konten: { ...SKR03, bank: "1361" } },
  { kontenrahmen: "SKR04", versteuerung: "soll", art: "dienstleister", konten: { ...SKR04, bank: "1461" } },
] as const;

describe.skipIf(!testDatabaseUrl)("Umsätze von Hand zuordnen (Postgres, #1867)", () => {
  let bank: typeof import("./index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    reports = await import("../auswertungen/reports.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_manual_entries, bank_neutralizations, write_offs, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts,
      company cascade`;
  });

  async function rechnung(netto: number) {
    const kunde = await contacts.createContact(actor, {
      kundennummer: "",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "buchhaltung@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await invoices.createDraft(actor, {
      contactId: kunde.id,
      issueDate: "2026-09-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistungen August", quantity: 1000, unit: "Psch.", unitPrice: netto, taxRate: 1900 }],
    });
    return invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
  }

  async function beleg() {
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]), filename: "software.jpg" });
    await documents.updateDocument(actor, id, {
      supplierName: "Werkzeugkiste GmbH",
      supplierUstId: "",
      invoiceNumber: "WK-17",
      documentDate: "2026-09-27",
      dueDate: null,
      category: "buero",
      payment: "bank",
      note: "",
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
    });
    await documents.bookDocument(actor, id);
    return id;
  }

  it.each(FAELLE)("bezahlt Rechnung und Beleg ($art, $kontenrahmen, $versteuerung)", async ({ kontenrahmen, versteuerung, art, konten }) => {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    const konto =
      art === "bank"
        ? await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE45 1203 0000 1234 5678 90" })
        : await bank.createProviderAccount(actor, { name: "Broker Provisionen", provider: "sonstige" });
    const invoice = await rechnung(20_000);
    const documentId = await beleg();
    const eingang = await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-07",
      amount: 23_800,
      counterpartyName: "Nordwerk Software GmbH",
      purpose: invoice.number ?? "",
    });
    const ausgang = await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-02",
      amount: -11_900,
      counterpartyName: "Werkzeugkiste GmbH",
      purpose: "WK-17",
    });
    await bank.allocate(actor, { kind: "invoice", transactionId: eingang.transactionId, invoiceId: invoice.id, amount: 23_800 });
    await bank.allocate(actor, { kind: "document", transactionId: ausgang.transactionId, documentId, amount: -11_900 });

    const salden = Object.fromEntries(
      (await sql`select account, sum(debit - credit)::int as saldo from journal_lines group by account having sum(debit - credit) <> 0 order by 1`).map((r) => [
        r.account,
        r.saldo,
      ]),
    );
    expect(salden).toEqual({
      [konten.bank]: 11_900,
      [konten.ust]: -3_800,
      [konten.vorsteuer]: 1_900,
      [konten.erloes]: -20_000,
      [konten.buero]: 10_000,
    });
    const september = await vat.computeVatFigures({ year: 2026, month: 9 });
    const oktober = await vat.computeVatFigures({ year: 2026, month: 10 });
    expect([september.tax81, oktober.tax81]).toEqual(versteuerung === "ist" ? [0, 3_800] : [3_800, 0]);
    expect(september.kz66 + oktober.kz66).toBe(1_900);
    // EÜR nach Zu- und Abfluss (§ 11 EStG), auch bei Soll: am Tag von Hand, nicht am Datum von Rechnung oder Beleg
    const { monthly } = await reports.euerForYear(2026);
    expect([monthly.einnahmen[8], monthly.einnahmen[9], monthly.ausgaben[8], monthly.ausgaben[9]]).toEqual([0, 20_000, 0, 10_000]);
    expect((await bank.listAccounts()).find((k) => k.id === konto.id)).toMatchObject({ openCount: 0 });
  });
});
