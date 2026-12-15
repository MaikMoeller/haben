import { strToU8, zipSync } from "fflate";
import { generateKeyPairSync } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GooglePlayClient } from "@haben/import";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Umsätze von Hand (#2914) im Konto eines Stores, bevor der Store verbunden war: Der Bericht übernimmt nur Monate nach dem
 * letzten Eintrag, sonst stünde derselbe Monat zweimal da. Bericht nachgebaut wie in import.test.ts, erfundene Werte.
 */

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "haben@projekt.iam.gserviceaccount.com", private_key: rsa });

const monat = (name: string, tag: string) =>
  zipSync({
    [name]: strToU8(
      [
        "Description,Transaction Date,Transaction Time,Tax Type,Transaction Type,Refund Type,Product Title,Merchant Currency,Amount (Merchant Currency)",
        `GPA.1,"${tag}",12:00:00 PM PDT,,Charge,,App,EUR,10.00`,
      ].join("\n"),
    ),
  });

const berichte = new Map<string, Uint8Array>([
  ["earnings/earnings_202609.zip", monat("earnings_202609.csv", "Sep 3, 2026")],
  ["earnings/earnings_202610.zip", monat("earnings_202610.csv", "Oct 3, 2026")],
]);
const client: GooglePlayClient = {
  listEarnings: async () => [...berichte.keys()].map((name) => ({ name, month: `${name.slice(18, 22)}-${name.slice(22, 24)}`, size: 1 })),
  download: async (name) => berichte.get(name)!,
};

describe.skipIf(!testDatabaseUrl)("Store-Bericht nach Umsätzen von Hand (Postgres, #2914)", () => {
  let stores: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    stores = await import("./index.ts");
    bank = await import("../bank/index.ts");
    stores.setStoreClientFactories({ googleplay: () => client });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("übernimmt nur Monate nach dem letzten Eintrag; danach gibt es am Konto keinen Eintrag mehr", async () => {
    const konto = await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" });
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-09-30",
      amount: 850,
      counterpartyName: "Google Payment Ireland",
      purpose: "Auszahlung September",
    });
    await stores.saveStoreConnection(actor, { store: "googleplay", bucket: "pubsite_prod_rev_1", serviceAccountJson, fetchFrom: "2026-09" });
    const zweimal = [await stores.syncStore(actor, "googleplay", new Date("2026-11-10T10:00:00Z"))];
    zweimal.push(await stores.syncStore(actor, "googleplay", new Date("2026-11-11T10:00:00Z")));
    expect(zweimal.map((r) => r.imported.added)).toEqual([1, 0]);
    expect(await sql`select booking_date::text as tag, amount from bank_transactions where bank_account_id = ${konto.id} order by booking_date`).toEqual([
      { tag: "2026-09-30", amount: 850 },
      { tag: "2026-10-31", amount: 1_000 },
    ]);
    await expect(
      bank.umsatzEintragen(actor, {
        id: crypto.randomUUID(),
        bankAccountId: konto.id,
        bookingDate: "2026-11-02",
        amount: 100,
        counterpartyName: "Google Payment Ireland",
        purpose: "Nachtrag",
      }),
    ).rejects.toThrow(/Berichten von Google Play/);
  });
});

describe.skipIf(!testDatabaseUrl)("Auszahlung nach Umsätzen von Hand im Konto des Stores (Postgres, #2914)", () => {
  let stores: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate bank_manual_entries, bank_manual_entry_references, allocations, import_batches, bank_transactions,
      bank_imports, store_connections, bank_accounts, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'SKR03', 'ist')`;
    stores = await import("./index.ts");
    bank = await import("../bank/index.ts");
    db = await import("../../db/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  const zeile = (bookingDate: string, amount: number, purpose: string, bankReference: string) => ({
    index: 0,
    bookingDate,
    amount,
    currency: "EUR",
    counterpartyName: "Google Play",
    purpose,
    bankReference,
  });

  it("legt die Auszahlung eines berichteten Monats an, auch wenn danach ein Monat von Hand eingetragen ist", async () => {
    // August kam noch aus dem Bericht, danach wurde die Verbindung entfernt und der September von Hand eingetragen
    const google = (await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" })).id;
    const giro = (await bank.createAccount(actor, { name: "Geschäftskonto", iban: "DE12500105170648489890" })).id;
    await db.db.transaction(async (tx) => {
      const statement = { currency: "EUR", warnings: [] };
      const august = zeile("2026-08-31", 850, "August", "googleplay-earnings-2026-08");
      await bank.storeStatement(tx, { ...statement, format: "googleplay-earnings", transactions: [august] }, { filename: "bericht", sha256: "r1" }, google);
      const eingang = { ...zeile("2026-09-28", 850, "Auszahlung", "bank-google-1"), counterpartyName: "Google Payment Ireland Ltd" };
      await bank.storeStatement(
        tx,
        { ...statement, format: "dkb-csv", accountIban: "DE12500105170648489890", transactions: [eingang] },
        { filename: "giro", sha256: "g1" },
        giro,
      );
    });
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: google,
      bookingDate: "2026-09-30",
      amount: 1_200,
      counterpartyName: "Google Play",
      purpose: "Umsatz September",
    });
    const [eingang] = await sql`select id from bank_transactions where bank_reference = 'bank-google-1'`;
    const view = await stores.storePayoutView(eingang!.id);
    expect(view!.months).toHaveLength(1);
    await expect(stores.takeOverStorePayout(actor, { transactionId: eingang!.id, monthIds: [view!.months[0]!.id] })).resolves.toEqual({ difference: 0 });
    expect(await sql`select amount from bank_transactions where bank_account_id = ${google} order by booking_date, amount`).toEqual([
      { amount: 850 },
      { amount: -850 },
      { amount: 1_200 },
    ]);
  });
});

describe.skipIf(!testDatabaseUrl)("Store-Bericht nach Umsätzen von Hand mitten im Monat (Postgres, #2914)", () => {
  let stores: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate bank_manual_entries, bank_manual_entry_references, allocations, import_batches, bank_transactions,
      bank_imports, store_reports, store_connections, bank_accounts, journal_lines, journal_entries, company cascade`;
    stores = await import("./index.ts");
    bank = await import("../bank/index.ts");
    stores.setStoreClientFactories({ googleplay: () => client });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("lässt den Monat des letzten Eintrags ganz aus und nennt ihn, statt seine ersten Tage doppelt zu übernehmen", async () => {
    const konto = await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" });
    await bank.umsatzEintragen(actor, {
      id: crypto.randomUUID(),
      bankAccountId: konto.id,
      bookingDate: "2026-10-15",
      amount: 400,
      counterpartyName: "Google Payment Ireland",
      purpose: "Einnahmen 1. bis 15. Oktober",
    });
    await stores.saveStoreConnection(actor, { store: "googleplay", bucket: "pubsite_prod_rev_1", serviceAccountJson, fetchFrom: "2026-09" });
    const ergebnis = await stores.syncStore(actor, "googleplay", new Date("2026-11-10T10:00:00Z"));
    expect(ergebnis.imported.added).toBe(0);
    expect(ergebnis.imported.messages).toEqual(
      ["09", "10"].map((m) => `earnings_2026${m}.zip: nicht übernommen, die Umsätze bis 15.10.2026 sind von Hand eingetragen.`),
    );
    expect(await sql`select booking_date::text as tag, amount from bank_transactions where bank_account_id = ${konto.id}`).toEqual([
      { tag: "2026-10-15", amount: 400 },
    ]);
  });
});
