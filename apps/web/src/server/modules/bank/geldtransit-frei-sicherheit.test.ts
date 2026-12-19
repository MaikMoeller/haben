import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Geldtransit mit frei gewählter Gegenbuchung (#2094): Mit einem Konto „Anderer Zahlungsdienstleister“ (sonstige) passt nie
 * eine Gegenpartei. Wählt die Person die Gegenbuchung selbst, bucht Haben beide Seiten über das Geldtransitkonto; die
 * Prüfung der Gegenpartei für PayPal, Stripe und Co. bleibt für den Vorschlag. Nur Testdaten.
 */

const GESCHAEFT_IBAN = "DE12120300001234567890";

describe.skipIf(!testDatabaseUrl)("Angriffstests freie Wahl Geldtransit (Sicherheitsprüfung #2094)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let geschaeft: string;
  let sonstige: string;
  let zweite: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: string, versteuerung: string) {
    await leeren(sql)`truncate write_offs, allocations, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', ${GESCHAEFT_IBAN}, ${versteuerung}, ${kontenrahmen}, 14, 'einzelunternehmen', false)`;
    const [konto] = await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose)
      values ('Geschäftskonto', ${GESCHAEFT_IBAN}, 'geschaeft') returning id`;
    geschaeft = konto!.id;
    sonstige = (await bank.createProviderAccount(actor, { name: "Marktplatz", provider: "sonstige" })).id;
    zweite = (await bank.createProviderAccount(actor, { name: "Zahlungsdienst", provider: "sonstige" })).id;
  }

  let folge = 0;
  /** Ein Umsatz mit Betrag in Cent; `datum` als ISO */
  async function umsatz(konto: string, datum: string, betrag: number, name = "Gegenpartei", zweck = "Übertrag", referenz: string | null = null) {
    folge++;
    const [quelle] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto}, ${`datei-${folge}`}, ${`hash-${folge}`}, 'enablebanking', 1, 0) returning id`;
    const [row] = await sql<
      { id: string }[]
    >`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, bank_reference, dedup_hash)
      values (${konto}, ${quelle!.id}, ${datum}, ${betrag}, ${name}, ${zweck}, ${referenz}, ${`dedup-${folge}`}) returning id`;
    return row!.id;
  }

  const zugeordnet = async () => (await sql<{ n: number }[]>`select count(*)::int as n from allocations`)[0]!.n;

  const ausgeschlossen = async (konto: string) => sql`update bank_accounts set excluded_at = now() where id = ${konto}`;

  it("ausgeschlossenes Konto taucht nicht als freie Gegenbuchung auf", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000);
    const ein = await umsatz(sonstige, "2026-02-05", 100_000);
    await ausgeschlossen(geschaeft);
    expect((await bank.freieGegenbuchungen(ein)).map((c) => c.id)).not.toContain(aus);
  });

  it("freie Wahl bucht nicht auf ein ausgeschlossenes Konto", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000);
    const ein = await umsatz(sonstige, "2026-02-05", 100_000);
    await ausgeschlossen(geschaeft);
    await expect(bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein, freeChoice: true })).rejects.toThrow();
    expect(await zugeordnet()).toBe(0);
  });

  it("gleichzeitige freie Wahl desselben Umsatzes bucht höchstens einmal", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000);
    const e1 = await umsatz(sonstige, "2026-02-05", 100_000);
    const e2 = await umsatz(zweite, "2026-02-05", 100_000);
    const r = await Promise.allSettled([
      bank.allocateTransfer(actor, { transactionId: aus, counterpartId: e1, freeChoice: true }),
      bank.allocateTransfer(actor, { transactionId: e2, counterpartId: aus, freeChoice: true }),
      bank.allocateTransfer(actor, { transactionId: e1, counterpartId: aus, freeChoice: true }),
    ]);
    expect(r.filter((x) => x.status === "fulfilled").length).toBe(1);
    expect(await zugeordnet()).toBe(2);
  });

  it("Übertrag Geschäfts- und Privatkonto ohne Dienstleister bleibt auch mit freier Wahl abgelehnt", async () => {
    await firma("SKR03", "soll");
    const privat = (
      await sql<{ id: string }[]>`insert into bank_accounts (name, iban, purpose) values ('Privat', 'DE02120300000000202051', 'privat') returning id`
    )[0]!.id;
    const aus = await umsatz(geschaeft, "2026-02-05", -100_000);
    const ein = await umsatz(privat, "2026-02-05", 100_000);
    await expect(bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein, freeChoice: true })).rejects.toThrow();
    expect(await zugeordnet()).toBe(0);
  });

  it("abgeschlossenes Jahr bleibt gesperrt", async () => {
    await firma("SKR03", "soll");
    const aus = await umsatz(geschaeft, "2025-02-05", -100_000);
    const ein = await umsatz(sonstige, "2025-02-05", 100_000);
    await sql`insert into year_closings (year) values (2025)`.catch(() => undefined);
    await expect(bank.allocateTransfer(actor, { transactionId: aus, counterpartId: ein, freeChoice: true })).rejects.toThrow();
    expect(await zugeordnet()).toBe(0);
  });
});
