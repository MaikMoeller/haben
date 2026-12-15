import { statementFromBatch, validateBatch } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Umsätze von Hand bei Zahlungsdienstleistern (#2914): ein Konto ohne Abruf, ohne Store-Verbindung und ohne externe Quelle,
 * etwa Provisionen bei einem Broker („sonstige“), bekommt dieselben Einträge wie ein Bankkonto (#1867). Wechselt es später
 * die Quelle, kommt nichts doppelt: Datei, externe Quelle und der erste Abruf über einen Adapter beginnen nach dem letzten
 * Eintrag. Erfundene Daten.
 */

/** Shopify-Payments-Export mit einer Zahlung je Tag, ohne Gebühr (Spalten wie in packages/import/src/psp.test.ts) */
function shopifyCsv(tage: string[]) {
  const kopf =
    "Transaction Date,Type,Order,Card Brand,Card Source,Payout Status,Payout Date,Payout ID,Available On,Amount,Fee,Net,Checkout,Payment Method Name,Presentment Amount,Presentment Currency,Currency";
  const zeilen = tage.map((tag, i) => `${tag} 12:00:00 +0200,charge,#10${i},visa,online,pending,,,,20.00,0.00,20.00,c${i},card,20.00,EUR,EUR`);
  return { bytes: new TextEncoder().encode([kopf, ...zeilen].join("\n")), filename: "shopify.csv" };
}

/** Eine Lieferung nach dem Importvertrag, wie sie ein Adapter (PayPal, Stripe …) beim ersten Abruf baut */
function lieferung(provider: string, externalAccountId: string, tage: string[]) {
  return {
    contractVersion: 1,
    provider,
    externalAccountId,
    idempotencyKey: `abruf-${Math.random()}`,
    fetchedAt: "2026-10-31T23:00:00+01:00",
    coverage: { from: "2026-10-01", to: "2026-10-31" },
    part: { fetchId: "abruf-1", index: 0, last: true },
    movements: tage.map((tag, i) => ({
      sourceEventId: `TX-${i}`,
      component: "main",
      kind: "payment",
      bookingDate: tag,
      amount: 2_000,
      currency: "EUR",
      counterpartyName: "Erika Beispiel",
      purpose: `Provision ${tag}`,
    })),
    balances: [],
  };
}

describe.skipIf(!testDatabaseUrl)("Umsätze von Hand bei Zahlungsdienstleistern (Postgres, #2914)", () => {
  let bank: typeof import("./index.ts");
  let db: typeof import("../../db/index.ts");
  let importBatch: typeof import("./import-batch.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let kontoId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    db = await import("../../db/index.ts");
    importBatch = await import("./import-batch.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate bank_manual_entries, bank_neutralizations, allocations, import_sources, import_batches, bank_transactions,
      bank_imports, psp_connections, etsy_connections, amazon_sp_connections, store_connections, bank_accounts, journal_lines,
      journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist')`;
    kontoId = (await bank.createProviderAccount(actor, { name: "Broker Provisionen", provider: "sonstige" })).id;
  });

  const eintrag = (angaben: Partial<import("./von-hand.ts").UmsatzEintragenInput> = {}) => ({
    id: crypto.randomUUID(),
    bankAccountId: kontoId,
    bookingDate: "2026-10-10",
    amount: 2_000,
    counterpartyName: "Beispiel Broker AG",
    purpose: "Provision Oktober",
    reference: "Kontoübersicht Oktober, Zeile 3",
    ...angaben,
  });

  const konten = async () => {
    const alle = await sql<{ id: string; purpose: string; excluded_at: Date | null }[]>`select id, purpose, excluded_at from bank_accounts`;
    return bank.vonHandKonten(alle.map((k) => ({ id: k.id, purpose: k.purpose, excludedAt: k.excluded_at })));
  };

  it("trägt bei einem Zahlungsdienstleister ohne Quelle ein, trägt die Fundstelle nach und storniert", async () => {
    expect(await konten()).toEqual([kontoId]);
    const { transactionId } = await bank.umsatzEintragen(actor, eintrag());
    const [umsatz] = await sql`select t.amount, t.currency, i.format from bank_transactions t join bank_imports i on i.id = t.import_id
      where t.id = ${transactionId}`;
    expect(umsatz).toEqual({ amount: 2_000, currency: "EUR", format: "hand" });
    await bank.fundstelleSetzen(actor, { transactionId, reference: "Kontoübersicht Oktober, Zeile 4" });
    expect(await bank.vonHand(transactionId)).toMatchObject({ reference: "Kontoübersicht Oktober, Zeile 4", storniert: false });
    const storno = await bank.umsatzStornieren(actor, transactionId);
    expect(await bank.vonHand(storno.transactionId)).toMatchObject({ stornoVon: transactionId });
    // Ohne Anfangsbestand ist der Saldo die Summe der Umsätze: Eintrag und Storno heben sich auf
    expect((await bank.listAccounts()).find((k) => k.id === kontoId)).toMatchObject({ openCount: 0, providerBalance: 0 });
  });

  it("lehnt Zahlungsdienstleister mit Abruf, Store-Verbindung oder externer Quelle ab", async () => {
    const paypal = (await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" })).id;
    // Ohne gewähltes Konto schreibt der Abruf ins älteste freie PayPal-Konto (freiesKonto)
    await sql`insert into psp_connections (provider, name, account_id, ciphertext, fetch_from, abruf_start)
      values ('paypal', 'PayPal', 'HAENDLER1', '\\x00', '2026-10-01', '2026-10-01')`;
    await expect(bank.umsatzEintragen(actor, eintrag({ bankAccountId: paypal }))).rejects.toThrow(/nur aus einer Quelle/);

    const etsy = (await bank.createProviderAccount(actor, { name: "Etsy", provider: "etsy" })).id;
    await sql`insert into etsy_connections (keystring, shop_id, ciphertext, fetch_from, abruf_start) values ('k', '4711', '\\x00', '2026-10-01', '2026-10-01')`;
    await expect(bank.umsatzEintragen(actor, eintrag({ bankAccountId: etsy }))).rejects.toThrow(/nur aus einer Quelle/);

    const google = (await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" })).id;
    expect(await konten()).toContain(google);
    await sql`insert into store_connections (store, config, ciphertext, fetch_from) values ('googleplay', '{}', '\\x00', '2026-09-01')`;
    await expect(bank.umsatzEintragen(actor, eintrag({ bankAccountId: google }))).rejects.toThrow(/Google Play.*nur aus einer Quelle/);

    await bank.addExternalSource(actor, { accountId: kontoId, provider: "haben-broker", externalAccountId: "depot-1" });
    await expect(bank.umsatzEintragen(actor, eintrag())).rejects.toThrow(/nur aus einer Quelle/);
    expect(await konten()).toEqual([]);
  });

  it("trägt nach einer Datei erst ab dem Tag danach ein; eine spätere Datei übernimmt nur Tage nach dem letzten Eintrag", async () => {
    await bank.importStatement(actor, shopifyCsv(["2026-10-01", "2026-10-05"]), kontoId);
    await expect(bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-10-05" }))).rejects.toThrow(/bis 05\.10\.2026 importiert/);
    await bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-10-12" }));

    const ergebnis = await bank.importStatement(actor, shopifyCsv(["2026-10-11", "2026-10-12", "2026-10-14"]), kontoId);
    expect(ergebnis).toMatchObject({ added: 1, vonHandAusgelassen: { anzahl: 2, von: "2026-10-11", bis: "2026-10-12", letzterEintrag: "2026-10-12" } });
    expect(await sql`select booking_date::text as tag from bank_transactions order by booking_date`).toEqual(
      ["2026-10-01", "2026-10-05", "2026-10-12", "2026-10-14"].map((tag) => ({ tag })),
    );
  });

  it("gibt eine externe Quelle erst ab dem Tag nach dem letzten Eintrag frei", async () => {
    await bank.umsatzEintragen(actor, eintrag({ bookingDate: "2026-10-12" }));
    await expect(
      bank.addExternalSource(actor, { accountId: kontoId, provider: "haben-broker", externalAccountId: "depot-1", cutoverDate: "2026-10-12" }),
    ).rejects.toThrow(/frühestens am 2026-10-13/);
    const quelle = await bank.addExternalSource(actor, { accountId: kontoId, provider: "haben-broker", externalAccountId: "depot-1" });
    expect(quelle.cutoverDate).toBe("2026-10-13");
  });

  it("lässt den ersten Abruf über einen Adapter keinen eingetragenen Tag doppelt anlegen", async () => {
    const paypal = (await bank.createProviderAccount(actor, { name: "PayPal", provider: "paypal" })).id;
    await bank.umsatzEintragen(actor, eintrag({ bankAccountId: paypal, bookingDate: "2026-10-12" }));
    // Danach verbunden: Das Fenster des Adapters beginnt am Monatsanfang, vor dem Eintrag
    const body = lieferung("paypal", "HAENDLER1", ["2026-10-03", "2026-10-12", "2026-10-20"]);
    const binding = { provider: "paypal", externalAccountId: "HAENDLER1", accountKind: "psp" as const };
    const geprueft = validateBatch(body, binding);
    if (!geprueft.ok) throw new Error(geprueft.problems.join(" "));
    const { statement, eventOf } = statementFromBatch(geprueft.batch, "psp");
    await db.db.transaction((tx) =>
      importBatch.storeBatch(tx, { batch: geprueft.batch, binding, statement, eventOf, source: { filename: "paypal-abruf.json", sha256: "a1" } }, paypal),
    );
    expect(await sql`select booking_date::text as tag from bank_transactions where bank_account_id = ${paypal} order by booking_date`).toEqual([
      { tag: "2026-10-12" },
      { tag: "2026-10-20" },
    ]);
    const [quelle] = await sql`select cutover_date::text as stichtag from import_sources where bank_account_id = ${paypal}`;
    expect(quelle).toEqual({ stichtag: "2026-10-13" });
  });

  it("übernimmt aus einem Abruf, der Auszüge speichert (Amazon), nur Tage nach dem letzten Eintrag", async () => {
    const { storeStatement } = await import("./statement-import.ts");
    const amazon = (await bank.createProviderAccount(actor, { name: "Amazon.de", provider: "amazon", marketplace: "Amazon.de" })).id;
    await bank.umsatzEintragen(actor, eintrag({ bankAccountId: amazon, bookingDate: "2026-10-12" }));
    const tag = (bookingDate: string, index: number) => ({
      index,
      bookingDate,
      amount: 2_000,
      counterpartyName: "Beispiel Broker AG",
      purpose: `Provision ${bookingDate}`,
      currency: "EUR",
    });
    const ergebnis = await db.db.transaction((tx) =>
      storeStatement(
        tx,
        {
          format: "amazon-settlement",
          currency: "EUR",
          transactions: [tag("2026-10-11", 0), tag("2026-10-15", 1)],
          warnings: [],
          periodFrom: "2026-10-01",
          periodTo: "2026-10-15",
        },
        { filename: "abrechnung.txt", sha256: "b2" },
        amazon,
      ),
    );
    expect(ergebnis).toMatchObject({ added: 1, vonHandAusgelassen: { anzahl: 1, von: "2026-10-11", bis: "2026-10-11" } });
  });

  it("schließt eine Amazon-Abrechnung ganz vor dem letzten Eintrag ab, damit der Abruf sie nicht jedes Mal neu lädt", async () => {
    const { storeStatement } = await import("./statement-import.ts");
    const amazon = (await bank.createProviderAccount(actor, { name: "Amazon.de", provider: "amazon", marketplace: "Amazon.de" })).id;
    await bank.umsatzEintragen(actor, eintrag({ bankAccountId: amazon, bookingDate: "2026-10-12" }));
    const zeile = { index: 0, bookingDate: "2026-10-05", amount: 2_000, counterpartyName: "Amazon", purpose: "Verkauf", currency: "EUR" };
    const ergebnis = await db.db.transaction((tx) =>
      storeStatement(
        tx,
        { format: "amazon-settlement", currency: "EUR", transactions: [zeile], warnings: [], periodFrom: "2026-10-01", periodTo: "2026-10-07" },
        { filename: "abrechnung.txt", sha256: "b3", amazonReportId: "R-1" },
        amazon,
      ),
    );
    expect(ergebnis).toMatchObject({ added: 0, vonHandAusgelassen: { anzahl: 1, von: "2026-10-05", bis: "2026-10-05" } });
    expect(await db.db.transaction((tx) => bank.amazonReportAbgeschlossen(tx, "R-1"))).toBe(true);
    expect(await sql`select count(*)::int as n from bank_transactions where bank_account_id = ${amazon}`).toEqual([{ n: 1 }]);
  });
});
