import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Randfälle der zurückgenommenen Übernahme (#3969): Sperren, Hinweise, Folgebelege und Ausgaben */
describe.skipIf(!testDatabaseUrl)("Übernahme zurücknehmen, Randfälle (Postgres)", () => {
  let r: typeof import("./index.ts");
  let rueck: typeof import("./fremdrechnung-ruecknahme.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let vat: typeof import("../umsatzsteuer/index.ts");
  let archiv: typeof import("../archiv/export-invoices.ts");
  let sql: postgres.Sql;
  let falsch = "";
  let richtig = "";
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original aus Excel\n");

  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("./index.ts");
    rueck = await import("./fremdrechnung-ruecknahme.ts");
    contacts = await import("../stammdaten/contacts.ts");
    auswertungen = await import("../auswertungen/index.ts");
    vat = await import("../umsatzsteuer/index.ts");
    archiv = await import("../archiv/export-invoices.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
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
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate invoice_withdrawals, seals, vat_returns, year_closings, dunnings, write_offs, allocations, cash_entries, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto, datev_berater_nr, datev_mandant_nr)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 14, '[]'::jsonb, 1001, 1)`;
    falsch = await kunde("Falsch GmbH");
    richtig = await kunde("Richtig GmbH");
  });
  const adopt = (contactId: string, over: Record<string, unknown> = {}) =>
    r.adoptForeignInvoice(
      actor,
      { number: "EX-17", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }], ...over },
      pdf,
      kleinunternehmerStand,
    );

  it("gemeldete Voranmeldung sperrt nicht, die Kennzahlen stimmen nach der neuen Übernahme wieder", async () => {
    const a = await adopt(falsch);
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 9, 'sent', 10000, 0, 0, 1900, now())`;
    const kennzahlen = async () =>
      JSON.stringify(await vat.computeVatFigures({ year: 2026, month: 9 }), (k, v) => (["sources", "quellen"].includes(k) ? undefined : v))
        .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "")
        .replaceAll("Falsch GmbH", "K")
        .replaceAll("Richtig GmbH", "K");
    const vorher = await kennzahlen();
    await rueck.withdrawForeignInvoice(actor, a.id);
    await adopt(richtig);
    expect(await kennzahlen()).toBe(vorher);
  });

  it("abgeschlossenes Jahr sperrt, nichts bleibt halb gebucht", async () => {
    const a = await adopt(falsch);
    await sql`insert into year_closings (year) values (2026)`;
    await expect(rueck.withdrawForeignInvoice(actor, a.id)).rejects.toThrow(/abgeschlossen/);
    expect((await sql`select 1 from invoice_withdrawals`).length + (await sql`select 1 from journal_entries where reverses_id is not null`).length).toBe(0);
  });

  it("mit Mahnung geht es, danach lässt sich die zurückgenommene nicht mehr mahnen", async () => {
    const a = await adopt(falsch);
    await sql`insert into dunnings (invoice_id, level, date, due_date, open, total, intro, closing, pdf, pdf_sha256)
      values (${a.id}, 1, '2026-10-20', '2026-11-03', 11900, 11900, 'Guten Tag', 'Grüße', ${Buffer.from(pdf)}, ${"a".repeat(64)})`;
    await rueck.withdrawForeignInvoice(actor, a.id);
    await expect(r.dunningDraft(a.id, "2026-12-01")).rejects.toThrow();
    const b = await adopt(richtig);
    expect((await r.dunningDraft(b.id, "2026-12-01"))!.level).toBe(1);
  });

  it("ein Storno aus dem Fremdsystem findet danach die neue Rechnung", async () => {
    const a = await adopt(falsch);
    await rueck.withdrawForeignInvoice(actor, a.id);
    const fremd = await import("./fremdstorno.ts");
    expect(await fremd.cancelledForeignInvoice([{ number: "EX-17" }] as never)).toBeNull();
    const b = await adopt(richtig);
    expect((await fremd.cancelledForeignInvoice([{ number: "EX-17" }] as never))?.id).toBe(b.id);
  });

  it("DATEV-Export und Archiv enthalten beide Rechnungen samt Gegenbuchung", async () => {
    const a = await adopt(falsch);
    await rueck.withdrawForeignInvoice(actor, a.id);
    await adopt(richtig);
    const datev = await auswertungen.datevExport(2026, new Date("2026-12-31T12:00:00Z"));
    expect(datev.bookings).toBeGreaterThanOrEqual(3);
    const dateien: string[] = [];
    const probleme: string[] = [];
    let csv = "";
    for await (const f of archiv.invoiceFiles(2026, probleme)) {
      dateien.push(f.path);
      if (f.path.endsWith("rechnungen.csv")) csv = new TextDecoder().decode(f.content as Uint8Array);
    }
    expect(probleme).toEqual([]);
    expect(dateien.filter((d) => d.endsWith(".pdf"))).toHaveLength(2);
    // Die zurückgenommene ist im Archiv als solche erkennbar
    expect(csv).toMatch(/zurückgenommen/i);
  });

  it("die Liste nennt die zurückgenommene nicht als offen", async () => {
    const a = await adopt(falsch);
    await rueck.withdrawForeignInvoice(actor, a.id);
    const [zeile] = await r.listInvoices("2026-12-31");
    expect(zeile).toMatchObject({ id: a.id, listStatus: "storniert", withdrawn: true, open: 0 });
  });

  it("bekannte Grenze: für eine eigene oder aus dem Umzug stammende Rechnung bleibt die Nummer vergeben", async () => {
    const a = await adopt(falsch);
    await rueck.withdrawForeignInvoice(actor, a.id);
    const fehler = await sql`insert into invoices (number, lexoffice_voucher_id, kind, issue_date, due_date, payment_term_days)
      values ('EX-17', gen_random_uuid(), 'rechnung', '2026-10-01', '2026-10-01', 0)`.then(
      () => "angenommen",
      (e: Error) => e.message,
    );
    expect(fehler).toContain("invoices_number_unique");
  });
});
