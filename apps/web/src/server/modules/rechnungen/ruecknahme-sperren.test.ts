import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Was die Rücknahme einer Übernahme (#3969) sperrt und was danach nicht mehr geht */
describe.skipIf(!testDatabaseUrl)("Rücknahme: Sperren, Umzug, Versand (Postgres)", { timeout: 60_000 }, () => {
  let r: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let historie: typeof import("../archiv/kontakt-historie.ts");
  let legacy: typeof import("../archiv/legacy-open.ts");
  let storage: typeof import("../../storage.ts");
  let kasse: typeof import("../bank/cash-invoice.ts");
  let cash: typeof import("../bank/cash.ts");
  let bank: typeof import("../bank/index.ts");
  let mail: typeof import("./scheduled-mail.ts");
  let extern: typeof import("./external-finalize.ts");
  let versand: typeof import("./invoice-mail.ts");
  let raten: typeof import("./ratenzahlung-aendern.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original\n");
  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    historie = await import("../archiv/kontakt-historie.ts");
    legacy = await import("../archiv/legacy-open.ts");
    storage = await import("../../storage.ts");
    kasse = await import("../bank/cash-invoice.ts");
    cash = await import("../bank/cash.ts");
    bank = await import("../bank/index.ts");
    mail = await import("./scheduled-mail.ts");
    extern = await import("./external-finalize.ts");
    versand = await import("./invoice-mail.ts");
    raten = await import("./ratenzahlung-aendern.ts");
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate invoice_withdrawals, installment_plans, cash_entries, write_offs, allocations, seals, vat_returns, year_closings, journal_lines, journal_entries, invoice_lines, invoices,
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
  const adopt = (contactId: string, number = "EX-17") =>
    r.adoptForeignInvoice(
      actor,
      { number, issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }] },
      pdf,
      kleinunternehmerStand,
    );

  it("Kontaktseite: die zurückgenommene Rechnung zählt in der Jahressumme des falschen Kunden nicht mehr", async () => {
    const falsch = await kunde("Falsch GmbH");
    const { id } = await adopt(falsch);
    await r.withdrawForeignInvoice(actor, id);
    const { sales } = await historie.contactHistory(falsch, "2026-12-31");
    expect(sales.rows.map((z) => z.id)).toEqual([id]);
    expect(sales.years.map(({ year, net, gross }) => ({ year, net, gross }))).toEqual([{ year: 2026, net: 0, gross: 0 }]);
  });

  /** Offener Posten aus dem Umzug, Nummer EX-17, mit PDF */
  const umzugsposten = async (k: string): Promise<string> => {
    await sql`insert into lexoffice_imports (status, progress) values ('fertig', ${JSON.stringify({ phase: "fertig" })}::jsonb)`;
    const [row] = await sql`insert into lexoffice_vouchers (source, lexoffice_id, import_id, type, direction, number, date, due_date, status,
        contact_id, contact_name, net, tax, gross, taxes, categories, payment, raw)
      values ('lexoffice', ${crypto.randomUUID()}, (select id from lexoffice_imports limit 1), 'invoice', 'einnahme', 'EX-17', '2026-09-25',
        '2026-10-09', 'open', ${k}, 'Nordwerk GmbH', 10_000, 1_900, 11_900, ${JSON.stringify([{ rate: 1900, net: 10_000, tax: 1_900 }])}::jsonb, '[]'::jsonb,
        ${JSON.stringify({ status: "openRevenue", openAmount: 11_900, paidDate: null, items: [] })}::jsonb,
        ${JSON.stringify({ address: { name: "Nordwerk GmbH" } })}::jsonb)
      returning id`;
    const sha = await storage.storeFile(pdf);
    await sql`insert into lexoffice_voucher_files (voucher_id, role, filename, mime_type, sha256, size)
      values (${row!.id}, 'pdf', 'EX-17.pdf', 'application/pdf', ${sha}, ${pdf.byteLength})`;
    return row!.id;
  };

  it("Umzug mit der Nummer einer zurückgenommenen Übernahme: verständlicher Fachfehler", async () => {
    const k = await kunde("Nordwerk GmbH");
    const { id } = await adopt(k);
    await r.withdrawForeignInvoice(actor, id);
    const posten = await umzugsposten(k);
    const ergebnis = await legacy.takeOverLegacyItem(actor, posten).then(
      () => "übernommen",
      (e: Error) => e.message,
    );
    expect(ergebnis).toContain("EX-17 gibt es in Haben schon");
  });

  it("Umzug, eigene Rechnung und fremdes Storno sind ausgenommen, mit dem richtigen Weg in der Meldung", async () => {
    await legacy.takeOverLegacyItem(actor, await umzugsposten(await kunde("Nordwerk GmbH")));
    const [{ id }] = (await sql`select id from invoices where number = 'EX-17'`) as unknown as [{ id: string }];
    await expect(r.withdrawForeignInvoice(actor, id)).rejects.toThrow("beim Umzug als offener Posten übernommen");
    expect(await sql`select 1 from invoice_withdrawals`).toHaveLength(0);

    const { invoice } = (await r.getInvoice(id))!;
    expect(await r.ruecknahmeProblem({ ...invoice, lexofficeVoucherId: null, externalSource: null })).toContain("in Haben geschrieben");
    expect(await r.ruecknahmeProblem({ ...invoice, lexofficeVoucherId: null, externalSource: "fremdsystem", kind: "storno" })).toContain(
      "nicht die eines Stornos",
    );
  });

  it("Zahlung, Ausbuchung und Ratenzahlung sperren, aufgehoben nicht mehr", async () => {
    const k = await kunde("Kunde");
    const { id } = await adopt(k);
    const zahlung = await kasse.createCashInvoiceEntry(actor, { invoiceId: id, date: "2026-10-01", amount: 5_000 }, "2026-10-05");
    await expect(r.withdrawForeignInvoice(actor, id)).rejects.toThrow("Zahlung zugeordnet");
    await cash.reverseCashEntry(actor, zahlung.id, "2026-10-05");
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: id, date: "2026-10-05" });
    await expect(r.withdrawForeignInvoice(actor, id)).rejects.toThrow("ausgebucht");
    const [ab] = await bank.listWriteOffs({ invoiceId: id });
    await bank.reverseWriteOff(actor, ab!.id, "2026-10-05");
    const plan = JSON.stringify([
      { dueDate: "2026-11-02", amount: 6_000 },
      { dueDate: "2026-12-01", amount: 5_900 },
    ]);
    await sql`insert into installment_plans (invoice_id, installments, agreed_on, pdf_sha256) values (${id}, ${plan}::text::jsonb, '2026-10-05', ${"a".repeat(64)})`;
    await expect(r.withdrawForeignInvoice(actor, id)).rejects.toThrow("Ratenzahlung");
    await raten.ratenzahlungAufheben(actor, id, "2026-10-05");
    await r.withdrawForeignInvoice(actor, id);
    await expect(kasse.createCashInvoiceEntry(actor, { invoiceId: id, date: "2026-10-01", amount: 5_000 }, "2026-10-05")).rejects.toThrow("storniert");
    expect([...(await sql`select account, sum(debit - credit)::int s from journal_lines group by 1 having sum(debit - credit) <> 0`)]).toEqual([]);
  });

  it("geplante E-Mail zur zurückgenommenen Rechnung geht nicht hinaus", async () => {
    const { id } = await adopt(await kunde("Kunde"));
    expect(await mail.dropReason({ kind: "rechnung", id })).toBeNull();
    await r.withdrawForeignInvoice(actor, id);
    expect(await mail.dropReason({ kind: "rechnung", id })).toContain("zurückgenommen");
  });

  it("auf die zurückgenommene Rechnung lässt sich nicht bar kassieren", async () => {
    const { id } = await adopt(await kunde("Kunde"));
    await r.withdrawForeignInvoice(actor, id);
    await expect(kasse.createCashInvoiceEntry(actor, { invoiceId: id, date: "2026-10-01", amount: 5_000 }, "2026-10-05")).rejects.toThrow("storniert");
    expect(await sql`select 1 from cash_entries`).toHaveLength(0);
  });

  it("weder in Haben noch über die REST-API geht die zurückgenommene Rechnung per E-Mail hinaus", async () => {
    const { id } = await adopt(await kunde("Kunde"));
    const api = () => extern.finalizeExternalDraft(actor, id, { source: "fremdsystem", senden: true, umsatzStand: kleinunternehmerStand, auchUnbezahlt: true });
    expect(await api()).toMatchObject({ ok: true });
    await r.withdrawForeignInvoice(actor, id);
    expect(await api()).toMatchObject({ ok: false, code: "unprocessable", message: expect.stringContaining("zurückgenommen") });
    await expect(versand.loadInvoice(id)).rejects.toThrow("zurückgenommen");
  });

  it("die Datenbank nimmt einen Zähler ohne Rücknahme nicht an, auch keinen negativen", async () => {
    await adopt(await kunde("Kunde"));
    for (const zaehler of [-1, 1]) {
      await expect(sql`insert into invoices (number, external_source, external_id, external_sequence, kind, issue_date, due_date, payment_term_days)
        values ('EX-17', 'fremdsystem', 'EX-17', ${zaehler}, 'rechnung', '2026-10-01', '2026-10-01', 0)`).rejects.toThrow("ist vergeben");
    }
  });

  it("eine zurückgenommene Rechnung hält den Tag der Regelbesteuerung nicht mehr fest", async () => {
    const { id } = await adopt(await kunde("Kunde"));
    const festgehalten = async () => (await sql`select art from haben_regelbesteuerung_festgehalten('2026-09-01', '2026-12-31')`).map((z) => z.art);
    expect(await festgehalten()).toHaveLength(1);
    await r.withdrawForeignInvoice(actor, id);
    expect(await festgehalten()).toEqual([]);
  });
});
