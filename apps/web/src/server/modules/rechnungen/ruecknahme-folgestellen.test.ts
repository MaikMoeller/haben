import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Wo eine zurückgenommene Übernahme (#3969) sonst noch als geltende Rechnung auftauchte: Bank, Belege, REST-API, E-Mail */
describe.skipIf(!testDatabaseUrl)("Rücknahme: übrige Stellen (Postgres)", { timeout: 60_000 }, () => {
  let r: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original\n");
  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    bank = await import("../bank/index.ts");
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate invoice_withdrawals, mail_bounces, mail_log, bank_transactions, bank_imports, bank_accounts, installment_plans, cash_entries, write_offs, allocations, seals, vat_returns, year_closings, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14, '[]'::jsonb)`;
  });
  const kunde = async (name: string) =>
    (
      await contacts.createContact(actor, {
        kundennummer: "",
        name,
        strasse: "Marktplatz 3",
        plz: "93047",
        ort: "Regensburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  const andere = new TextEncoder().encode("%PDF-1.7\n% Andere Rechnung\n");
  const mit = async (number: string, bytes: Uint8Array) =>
    r.adoptForeignInvoice(
      actor,
      { number, issueDate: "2026-09-25", dueDate: "2026-10-09", contactId: await kunde("Kunde"), taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }] },
      bytes,
      kleinunternehmerStand,
    );

  it("Nummer vertippt: Der Weg zur neuen Rechnung folgt der Datei, nicht der Nummer", async () => {
    const a = await mit("EX-17", pdf);
    await r.withdrawForeignInvoice(actor, a.id, "Nummer vertippt");
    const alt = (await r.getInvoice(a.id))!.invoice;
    await mit("EX-17", andere);
    expect(await r.neuUebernommen(alt)).toBeNull();
    const b = await mit("EX-18", pdf);
    expect(await r.neuUebernommen(alt)).toEqual({ id: b.id, number: "EX-18" });
  });

  it("Bank: keine Zahlung auf die zurückgenommene Rechnung", async () => {
    const a = await mit("EX-17", pdf);
    await r.withdrawForeignInvoice(actor, a.id);
    const konto = await bank.createAccount(actor, { name: "Giro", iban: "DE02120300000000202051", purpose: "geschaeft" } as never);
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto.id}, 'giro.csv', ${"b".repeat(64)}, 'swan', 1, 0) returning id`;
    const [tx] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto.id}, ${imp!.id}, '2026-10-02', 11900, 'Kunde', 'EX-17', 'g1') returning id`;
    await expect(bank.allocate(actor, { kind: "invoice", transactionId: tx!.id, invoiceId: a.id, amount: 11_900 } as never)).rejects.toThrow("zurückgenommen");
  });

  it("Belege: Die Datei gehört zu keiner geltenden Rechnung mehr, und der Beleg nennt die Rücknahme statt eines Stornos", async () => {
    const { rechnungZurDatei: geltende } = await import("../belege/rechnung-uebernommen.ts");
    const { rechnungZurDatei } = await import("../belege/rechnung-zur-datei.ts");
    const { knownInvoiceNumber } = await import("../belege/own-invoice.ts");
    const a = await mit("EX-17", pdf);
    const sha = (await r.getInvoice(a.id))!.invoice.pdfSha256!;
    expect(await geltende(sha)).toBe(a.id);
    expect(await rechnungZurDatei(sha)).toMatchObject({ rechnungStorniert: false, rechnungZurueckgenommen: false });
    expect(await knownInvoiceNumber("EX-17", 11_900 as never, "EUR")).toBe("EX-17");
    await r.withdrawForeignInvoice(actor, a.id);
    expect(await geltende(sha)).toBeNull();
    expect(await rechnungZurDatei(sha)).toMatchObject({ rechnungId: a.id, rechnungStorniert: true, rechnungZurueckgenommen: true });
    expect(await knownInvoiceNumber("EX-17", 11_900 as never, "EUR")).toBeNull();
    // Neu übernommen und dann storniert: Es zählt der Storno, nicht die frühere Rücknahme
    const b = await mit("EX-17", pdf);
    await r.cancelInvoice(actor, b.id, "2026-10-01");
    expect(await rechnungZurDatei(sha)).toMatchObject({ rechnungId: b.id, rechnungStorniert: true, rechnungZurueckgenommen: false });
  });

  it("Korrektur zu einer Rechnung vor dem Start: kein Konflikt mit der zurückgenommenen", async () => {
    const { db } = await import("../../db/index.ts");
    const a = await mit("EX-17", pdf);
    expect(await r.korrekturVorStartKonflikt(db, "GS-1", "EX-17")).toContain("liegt schon in Haben");
    await r.withdrawForeignInvoice(actor, a.id);
    expect(await r.korrekturVorStartKonflikt(db, "GS-1", "EX-17")).toBeNull();
  });

  it("Zu erledigen: kein Hinweis mehr auf die unzustellbare E-Mail", async () => {
    const a = await mit("EX-17", pdf);
    const [log] =
      await sql`insert into mail_log (kind, recipient, subject, ok, invoice_id) values ('rechnung', 'k@example.com', 'Ihr Beleg', true, ${a.id}) returning id`;
    await sql`insert into mail_bounces (mail_log_id, recipient, reported_at) values (${log!.id}, 'k@example.com', now())`;
    expect(await r.undeliveredMails()).toHaveLength(1);
    await r.withdrawForeignInvoice(actor, a.id);
    expect(await r.undeliveredMails()).toEqual([]);
  });
});
