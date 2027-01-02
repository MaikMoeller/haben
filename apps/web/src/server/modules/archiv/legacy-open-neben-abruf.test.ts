import { setTimeout as warte } from "node:timers/promises";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { fetchFn, id, KEY, kontoLeeren, listItem, open, PAID, paid, sales, state } from "./test-lexware-konto.ts";

/** Übernahme eines offenen Postens neben einem laufenden Abruf (#4516): Sperrreihenfolge und Prüfung des Stands. Alle Daten erfunden. */
describe.skipIf(!testDatabaseUrl)("Offene Posten: Übernahme neben einem Abruf (Postgres)", () => {
  let sql: postgres.Sql;
  let lex: typeof import("./lexoffice.ts");
  let offen: typeof import("./legacy-open.ts");
  let uebernahme: typeof import("./legacy-open-uebernahme.ts");
  let stichtag: typeof import("../auswertungen/index.ts");
  let importId = "";

  beforeAll(async () => {
    sql = await setupTestDb();
    lex = await import("./lexoffice.ts");
    offen = await import("./legacy-open.ts");
    uebernahme = await import("./legacy-open-uebernahme.ts");
    stichtag = await import("../auswertungen/index.ts");
    const { LexofficeClient } = await import("@haben/import");
    lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: fetchFn, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    await lex.saveApiKey("test-user", KEY);
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
      'DE89370400440532013000', 'ist', 'SKR03')`;
    const [row] = await sql`insert into lexoffice_imports (status, progress) values ('fertig', '{}') returning id`;
    importId = row!.id;
  }, 60_000);
  beforeEach(() => {
    kontoLeeren();
  });
  afterAll(async () => {
    await sql?.end();
  });

  const rechnung = async (n: number) => {
    state.list = [listItem(n, "invoice", "open", { openAmount: 1190, totalAmount: 1190 })];
    state.docs.set(id(n), sales(n));
    state.payments.set(id(n), open(1190));
    await lex.startImport("test-user", { wait: true });
    const item = (await offen.openLegacyItems("2025-12-31")).find((i) => i.number === `B${n}`)!;
    expect(item.blocker).toBeNull();
    return item;
  };

  it("verklemmt sich nicht mit einem Abruf, der in einer Transaktion Zahlungen zu mehreren Belegen schreibt", async () => {
    const erster = await rechnung(1);
    const zweiter = await rechnung(2);
    const cutoff = await stichtag.legacyTakeoverCutoff("2025-12-31");
    // Wie storeBlock (sevdesk-payments.ts) und importCrossYearPayments: ein Beleg nach dem anderen, alles in einer Transaktion
    const zahlung = (tx: postgres.TransactionSql, voucherId: string) =>
      tx`insert into legacy_voucher_payments (voucher_id, import_id, source, external_id, date, amount, raw)
        values (${voucherId}, ${importId}, 'sevdesk', ${`z/${voucherId}`}, '2026-02-01', 1, '{}')`;
    let geschrieben = () => {};
    const begonnen = new Promise<void>((resolve) => (geschrieben = resolve));
    const abruf = sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await zahlung(tx, erster.id);
      geschrieben();
      await warte(500);
      await zahlung(tx, zweiter.id);
    });
    await begonnen;
    const ergebnisse = await Promise.allSettled([abruf, uebernahme.takeOver("test-user", zweiter, cutoff)]);
    const fehler = ergebnisse.flatMap((r) => (r.status === "rejected" ? [String((r.reason as Error).cause ?? r.reason)] : []));
    // „Stand hat sich geändert“ ist nach dem Fix erlaubt: Die Zahlung ist dann schon da
    expect(fehler.join()).not.toContain("deadlock");
  });

  it("übernimmt keinen Posten, dessen Stand am Stichtag inzwischen unklar ist", async () => {
    const item = await rechnung(3);
    const cutoff = await stichtag.legacyTakeoverCutoff("2025-12-31");
    state.list = [listItem(3, "invoice", "paid", { ...PAID, totalAmount: 1190 })];
    state.payments.set(id(3), paid(1190, "2026-02-01", "irgendeineNeueArt"));
    await lex.startImport("test-user", { wait: true });
    const neu = (await offen.openLegacyItems("2025-12-31")).find((i) => i.number === "B3")!;
    expect(neu).toMatchObject({ open: 119_000, blocker: expect.stringContaining("Stand am Stichtag unklar") });
    await expect(uebernahme.takeOver("test-user", item, cutoff)).rejects.toThrow("hat sich inzwischen geändert");
  });

  it("ein sehr hoher Rechnungsbetrag hält weitere Läufe nicht auf", async () => {
    state.list = [listItem(4, "invoice", "open", { openAmount: 23_800_000, totalAmount: 23_800_000 })];
    state.docs.set(
      id(4),
      sales(4, {
        totalPrice: { currency: "EUR", totalNetAmount: 20_000_000, totalGrossAmount: 23_800_000, totalTaxAmount: 3_800_000 },
        taxAmounts: [{ taxRatePercentage: 19, taxAmount: 3_800_000, netAmount: 20_000_000 }],
      }),
    );
    state.payments.set(id(4), open(23_800_000));
    await lex.startImport("test-user", { wait: true });
    expect(await lex.latestImport()).toMatchObject({ status: "fertig", progress: { imported: 1 } });
    await lex.startImport("test-user", { wait: true });
    expect(await lex.latestImport()).toMatchObject({ status: "fertig", error: null });
  });

  const schreibe = <T>(work: (tx: postgres.TransactionSql) => Promise<T>) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      return work(tx);
    });
  const grund = (r: PromiseSettledResult<unknown>) => (r.status === "rejected" ? String((r.reason as Error).cause ?? r.reason) : "ok");

  it("wartet auf einen Abruf, dessen Zahlungsstand noch nicht festgeschrieben ist, und sieht ihn danach", async () => {
    const item = await rechnung(21);
    const cutoff = await stichtag.legacyTakeoverCutoff("2025-12-31");
    let los = () => {};
    const begonnen = new Promise<void>((r) => (los = r));
    const abruf = schreibe(async (tx) => {
      await tx`insert into legacy_payment_states (voucher_id, import_id, as_of, status, payment, payment_ids, raw) values (${item.id}, ${importId}, now(), 'paid',
        ${JSON.stringify({ status: "balanced", openAmount: 0, paidDate: "2025-06-02", items: [{ type: "manualPayment", date: "2025-06-02", amount: 119000 }] })}::text::jsonb, '{}', '{}')`;
      los();
      await warte(600);
    });
    await begonnen;
    const [a, u] = await Promise.allSettled([abruf, uebernahme.takeOver("test-user", item, cutoff)]);
    expect([grund(a), grund(u)]).toEqual(["ok", expect.stringContaining("hat sich inzwischen geändert")]);
  });

  it("Nachtrag wartet auf eine laufende Übernahme und schreibt danach keinen Stand", async () => {
    const item = await rechnung(22);
    state.list = [listItem(22, "invoice", "paid", { ...PAID, totalAmount: 1190 })];
    state.payments.set(id(22), paid(1190, "2025-06-02"));
    const { LexofficeClient } = await import("@haben/import");
    let gebucht: Promise<unknown> = Promise.resolve();
    const client = (f: typeof fetch) =>
      lex.setLexofficeClientFactory((o) => new LexofficeClient({ ...o, fetch: f, minIntervalMs: 0, maxRetries: 0, sleep: async () => {} }));
    client((async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/payments/"))
        await new Promise<void>((los) => {
          gebucht = schreibe(async (tx) => {
            await tx`insert into documents (sha256, filename, mime_type, size, lexoffice_voucher_id) values ('nachtrag', 'b.pdf', 'application/pdf', 1, ${item.id})`;
            los();
            await warte(800);
          });
        });
      return fetchFn(input, init);
    }) as typeof fetch);
    await lex.startImport("test-user", { wait: true });
    await gebucht;
    client(fetchFn);
    expect(await sql`select 1 from legacy_payment_states where voucher_id = ${item.id}`).toHaveLength(0);
    expect((await lex.latestImport())!.progress.failed).toMatchObject([{ message: expect.stringContaining("gerade in Haben übernommen") }]);
  });
});
