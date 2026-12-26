import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Filter der Umsatzliste nach Zugang/Abgang und Duplikatsverdacht (#2589, Postgres)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const sortierung = { feld: "datum", richtung: "ab" } as const;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate write_offs, allocations, bank_duplicate_reviews, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
  });

  async function konto() {
    const stripe = await bank.createProviderAccount(actor, { name: "Stripe", provider: "stripe" });
    const csv = [
      "balance_transaction_id,created_utc,available_on_utc,currency,gross,fee,net,reporting_category,description",
      "txn_1,2026-10-01 10:00:00,2026-10-08 00:00:00,eur,59.50,0.00,59.50,charge,Rechnung",
      "txn_2,2026-10-02 10:00:00,2026-10-09 00:00:00,eur,10.00,0.00,10.00,charge,Spende",
      "txn_3,2026-10-08 06:00:00,2026-10-08 00:00:00,eur,-67.50,0.00,-67.50,payout,STRIPE PAYOUT",
    ].join("\n");
    await bank.importStatement(actor, { bytes: new TextEncoder().encode(csv), filename: "stripe.csv" }, stripe.id);
    return stripe.id;
  }
  const betraege = async (id: string, suche: Parameters<typeof bank.listTransactions>[2]) =>
    (await bank.listTransactions(id, "alle", suche, sortierung)).map((u) => u.amount).sort((a, b) => a - b);

  it("trennt Zugänge und Abgänge", async () => {
    const id = await konto();
    expect(await betraege(id, { text: "" })).toEqual([-6750, 1000, 5950]);
    expect(await betraege(id, { text: "", richtung: "zugang" })).toEqual([1000, 5950]);
    expect(await betraege(id, { text: "", richtung: "abgang" })).toEqual([-6750]);
  }, 30_000);

  it("verbindet die Richtung mit dem Zeitraum und der Suche", async () => {
    const id = await konto();
    expect(await betraege(id, { text: "", richtung: "zugang", von: "2026-10-02" })).toEqual([1000]);
    expect(await betraege(id, { text: "", richtung: "abgang", bis: "2026-10-05" })).toEqual([]);
    expect(await betraege(id, { text: "Spende", richtung: "zugang" })).toEqual([1000]);
  }, 30_000);

  it("findet Gegenpartei und Verwendungszweck ohne Punkt in der Vergleichsform (#3447)", async () => {
    const id = await konto();
    const [abruf] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${id}, 'abc.csv', 'sha-abc-3447', 'csv', 2, 0) returning id`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      values (${id}, ${abruf!.id}, '2026-10-03', -4200, 'A.B.C. Strom', 'Abschlag', 'abc-3447-1'),
             (${id}, ${abruf!.id}, '2026-10-04', -4300, 'Stadtwerke', 'A.B.C. Abschlag', 'abc-3447-2')`;
    const zwecke = async (text: string) => (await bank.listTransactions(id, "alle", { text }, sortierung)).map((u) => u.purpose).sort();
    expect(await zwecke("ABC")).toEqual(["A.B.C. Abschlag", "Abschlag"]);
    expect(await zwecke("A.B.C.")).toEqual(["A.B.C. Abschlag", "Abschlag"]);
    expect(await zwecke("ABDX")).toEqual([]);
  }, 30_000);

  it("zählt mit countOpenTransactions nur offene Umsätze, Zeile für Zeile wie die Liste mit „offen“", async () => {
    const id = await konto();
    const umsatz = async (zweck: string) => (await bank.listTransactions(id, "alle", zweck))[0]!.id;
    await bank.allocate(actor, { kind: "privat", transactionId: await umsatz("Spende"), amount: 1_000 });
    await bank.allocate(actor, { kind: "privat", transactionId: await umsatz("Rechnung"), amount: 1_950 });
    // Teilweise zugeordnet ist noch offen, ganz zugeordnet nicht
    expect((await bank.listTransactions(id, "offen", "")).map((u) => u.open)).toEqual([-6_750, 4_000]);
    expect(await bank.countOpenTransactions(id)).toBe(2);
  }, 30_000);

  it("zeigt mit „Duplikate“ nur den Umsatz mit offenem Verdacht", async () => {
    const [konto1] =
      await sql`insert into bank_accounts (name, purpose, provider, ledger_index) values ('Zahlungsdienstkonto', 'zahlungsdienstleister', 'sonstige', 1) returning id`;
    const kontoId = String(konto1!.id);
    const umsatz = async (buchstabe: string) => {
      const [import1] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
        values (${kontoId}, ${buchstabe}, ${buchstabe}, 'enablebanking', 1, 0) returning id`;
      const [zeile] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, purpose, dedup_hash)
        values (${kontoId}, ${import1!.id}, '2026-10-05', -4999, ${buchstabe}, ${buchstabe}) returning id`;
      return String(zeile!.id);
    };
    const original = await umsatz("A");
    const verdacht = await umsatz("B");
    await sql`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${verdacht}, ${original})`;
    const ids = async (suche: Parameters<typeof bank.listTransactions>[2]) =>
      (await bank.listTransactions(kontoId, "alle", suche, sortierung)).map((u) => u.id);
    expect(await ids({ text: "" })).toHaveLength(2);
    expect(await ids({ text: "", dublette: true })).toEqual([verdacht]);
    expect(await ids({ text: "", dublette: true, richtung: "zugang" })).toEqual([]);
  }, 30_000);
});
