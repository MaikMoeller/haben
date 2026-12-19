import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const IBAN = "DE12120300001234567890";

describe.skipIf(!testDatabaseUrl)("Review #3441: freie Gegenbuchung, Randfälle", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let geschaeft: string;
  let sonstige: string;
  let n = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    await leeren(sql)`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', ${IBAN}, 'soll', 'SKR03', 14, 'einzelunternehmen', false)`;
    geschaeft = (await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose) values ('Geschäftskonto', ${IBAN}, 'geschaeft') returning id`)[0]!
      .id;
    sonstige = (await bank.createProviderAccount(actor, { name: "Marktplatz", provider: "sonstige" })).id;
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function umsatz(konto: string, datum: string, betrag: number) {
    n++;
    const [q] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, ${`d-${n}`}, ${`h-${n}`}, 'enablebanking', 1, 0) returning id`;
    return (
      await sql<{ id: string }[]>`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${konto}, ${q!.id}, ${datum}, ${betrag}, 'Gegenpartei', 'Übertrag', ${`dd-${n}`}) returning id`
    )[0]!.id;
  }

  it("Grenze: genau 5 Tage wählbar, 6 Tage nicht", async () => {
    const a = await umsatz(geschaeft, "2026-03-10", -777_00);
    const fuenf = await umsatz(sonstige, "2026-03-15", 777_00);
    const sechs = await umsatz(sonstige, "2026-03-16", 777_00);
    const davor5 = await umsatz(sonstige, "2026-03-05", 777_00);
    const davor6 = await umsatz(sonstige, "2026-03-04", 777_00);
    const ids = (await bank.freieGegenbuchungen(a)).map((c) => c.id);
    expect(ids.sort()).toEqual([fuenf, davor5].sort());
    expect(ids).not.toContain(sechs);
    expect(ids).not.toContain(davor6);
  });

  it("Konto ausgeschlossen: Gegenbuchung dort wird nicht angeboten", async () => {
    const fremd = (
      await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose) values ('Fremd', 'DE02120300000000202051', 'geschaeft') returning id`
    )[0]!.id;
    const a = await umsatz(sonstige, "2026-04-10", -555_00);
    const b = await umsatz(fremd, "2026-04-10", 555_00);
    await sql`update bank_accounts set excluded_at = now() where id = ${fremd}`;
    expect((await bank.freieGegenbuchungen(a)).map((c) => c.id)).not.toContain(b);
    expect(await bank.freieGegenbuchungen(b)).toEqual([]);
  });

  it("Konto ausgeschlossen: Buchen mit freier Wahl scheitert mit BankError statt Datenbankfehler", async () => {
    const fremd = (
      await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose) values ('Fremd 2', 'DE89370400440532013000', 'geschaeft') returning id`
    )[0]!.id;
    const a = await umsatz(sonstige, "2026-04-20", -333_00);
    const b = await umsatz(fremd, "2026-04-20", 333_00);
    await sql`update bank_accounts set excluded_at = now() where id = ${fremd}`;
    await expect(bank.allocateTransfer(actor, { transactionId: a, counterpartId: b, freeChoice: true })).rejects.toThrow(/ausgeschlossen/);
  });

  it("Dubletten-Verdacht: Umsatz mit offenem Verdacht wird nicht angeboten", async () => {
    const a = await umsatz(sonstige, "2026-05-10", -444_00);
    const orig = await umsatz(geschaeft, "2026-05-10", 444_00);
    const kopie = await umsatz(geschaeft, "2026-05-10", 444_00);
    await sql`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${kopie}, ${orig})`;
    const ids = (await bank.freieGegenbuchungen(a)).map((c) => c.id);
    expect(ids).toContain(orig);
    expect(ids).not.toContain(kopie);
  });

  it("Als privat markierter Umsatz wird weder angeboten noch selbst vorgeschlagen", async () => {
    const privat = (
      await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose) values ('Privatkonto', 'DE44500105175407324931', 'privat') returning id`
    )[0]!.id;
    const a = await umsatz(sonstige, "2026-06-10", -222_00);
    const b = await umsatz(privat, "2026-06-10", 222_00);
    await sql`insert into bank_private_marks (transaction_id) values (${b})`;
    expect((await bank.freieGegenbuchungen(a)).map((c) => c.id)).not.toContain(b);
    expect(await bank.freieGegenbuchungen(b)).toEqual([]);
  });
});
