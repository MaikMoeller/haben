import { EnableBankingApiError, type EnableBankingClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Ab wann ein Abruf als stockend gilt (#4221), an echten Läufen und ihren Zeilen im Abrufprotokoll. Was davon in die
 * Erinnerungsmail kommt, prüft finanzamt/fristen-bank.test.ts.
 */
const ACTOR = "test-user";
const IBAN_A = "DE12500105170648489890";
const IBAN_B = "DE02120300000000202051";

describe.skipIf(!testDatabaseUrl)("Stockende Kontoabrufe (#4221, Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  let kontoA = "";
  let kontoB = "";
  /** HTTP-Status, mit dem die Bank den Abruf eines Kontos ablehnt */
  const stoerung = new Map<string, number>();
  /** Konten mit einem vorgemerkten Umsatz: Der Lauf gilt dann als teilweise, obwohl er das Konto geholt hat */
  const vorgemerkt = new Set<string>();

  const uhr = (zeit: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(zeit), shouldAdvanceTime: true });
  /** Der Zeitplan läuft an jedem Tag einmal */
  async function taeglich(...tage: string[]) {
    for (const tag of tage) {
      uhr(`${tag}T07:00:00Z`);
      await bank.runDueBankSyncs(new Date());
      await bank.runDueFintsSyncs(new Date());
      await bank.runDueVividSyncs(new Date());
    }
  }
  /** Wie die Morgenmail: was noch nicht gemeldet ist, gilt danach als gemeldet */
  const gemeldet = new Set<string>();
  async function melden(tag: string) {
    const neu = await bank.stockendeAbrufe(tag, gemeldet);
    for (const key of neu.flatMap((a) => a.schluessel)) gemeldet.add(key);
    return neu.map((a) => `${a.bank} ${a.grund} ${a.seit}`);
  }
  const seit = async (tag: string) => (await bank.stockendeAbrufe(tag)).map((a) => `${a.bank} ${a.grund} ${a.seit}`);
  const freigegeben = () => [
    { uid: "a", iban: IBAN_A, label: "Geschäftskonto", identificationHash: "hash-a" },
    { uid: "b", iban: IBAN_B, label: "Rücklagen", identificationHash: "hash-b" },
  ];
  const konten = (...uids: ("a" | "b")[]) =>
    freigegeben()
      .filter((k) => uids.includes(k.uid as "a" | "b"))
      .map(({ label, ...k }) => ({ ...k, name: label, bankAccountId: k.uid === "a" ? kontoA : kontoB, syncedTo: null }));

  async function zustimmung(...uids: ("a" | "b")[]): Promise<string> {
    const { encrypt } = await import("../../crypto.ts");
    const [row] = await sql`insert into bank_connections (aspsp_name, aspsp_country, psu_type, status, ciphertext, accounts, released_accounts, valid_until)
      values ('Testbank', 'DE', 'business', 'aktiv', ${encrypt(Buffer.from("sitzung"))}, ${JSON.stringify(konten(...uids))}::jsonb,
        ${JSON.stringify(freigegeben())}::jsonb, '2027-06-30T12:00:00Z') returning id`;
    return row!.id;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    Object.assign(process.env, { ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: "unbenutzt", FINTS_PRODUKT_ID: "TESTPRODUKT" });
    bank = await import("./index.ts");
    bank.setEnableBankingClientFactory(
      () =>
        ({
          transactions: async (uid: string) => {
            const status = stoerung.get(uid);
            if (status) throw new EnableBankingApiError(`HTTP ${status}`, status, "/transactions");
            const heute = new Date().toISOString().slice(0, 10);
            return vorgemerkt.has(uid)
              ? [
                  {
                    entry_reference: `p-${heute}`,
                    transaction_amount: { currency: "EUR", amount: "20.00" },
                    credit_debit_indicator: "DBIT",
                    status: "PDNG",
                    booking_date: heute,
                  },
                ]
              : [];
          },
          balances: async () => [],
          deleteSession: async () => undefined,
        }) as unknown as EnableBankingClient,
    );
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  beforeEach(async () => {
    vi.useRealTimers();
    stoerung.clear();
    vorgemerkt.clear();
    gemeldet.clear();
    await leeren(sql)`truncate abruf_laeufe, import_sources, bank_connections, fints_connections, vivid_connections, bank_transactions, bank_imports,
      bank_accounts cascade`;
    kontoA = (await bank.createAccount(ACTOR, { name: "Geschäftskonto", iban: IBAN_A, purpose: "geschaeft" })).id;
    kontoB = (await bank.createAccount(ACTOR, { name: "Rücklagen", iban: IBAN_B, purpose: "geschaeft" })).id;
  });

  it("zählt ein neu gewähltes Konto erst ab seinem eigenen Fehlversuch, auch wenn frühere Läufe nur teilweise gelangen", async () => {
    vorgemerkt.add("a");
    const id = await zustimmung("a");
    await taeglich("2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23");
    expect((await sql`select distinct ergebnis from abruf_laeufe`).map((l) => l.ergebnis)).toEqual(["teilweise"]);
    stoerung.set("b", 503);
    uhr("2026-11-24T08:30:00Z");
    await bank.chooseConnectionAccounts(ACTOR, id, ["a", "b"]);
    expect(await seit("2026-11-24")).toEqual([]);
    await taeglich("2026-11-25");
    expect(await seit("2026-11-26")).toEqual(["Testbank fehler 2026-11-24"]);
  });

  it("zählt ein wieder aufgenommenes Konto als eigene Störung, nicht als die des anderen", async () => {
    await zustimmung("a", "b");
    await sql`update bank_accounts set closed_on = '2026-10-31' where id = ${kontoB}`;
    // 400 lehnt nur den Zeitraum ab und hält ein schon abgerufenes Konto an, ohne den Lauf scheitern zu lassen
    await taeglich("2026-11-30");
    stoerung.set("a", 400);
    await taeglich("2026-12-01", "2026-12-02", "2026-12-03");
    expect(await melden("2026-12-03")).toEqual(["Testbank fehler 2026-12-01"]);
    await sql`update bank_accounts set closed_on = null where id = ${kontoB}`;
    stoerung.set("b", 503);
    await taeglich("2026-12-05", "2026-12-06", "2026-12-07");
    expect(await melden("2026-12-07")).toEqual(["Testbank fehler 2026-12-05"]);
  });

  it("nennt einen Ausfall einmal, der erst ein Konto und am nächsten Tag die ganze Verbindung trifft", async () => {
    await zustimmung("a", "b");
    await taeglich("2026-11-30");
    stoerung.set("b", 503);
    await taeglich("2026-12-01");
    stoerung.set("a", 503);
    await taeglich("2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05");
    expect(await seit("2026-12-05")).toEqual(["Testbank fehler 2026-12-01"]);
  });

  it("meldet ein drittes Konto auch, wenn sich das zuerst ausgefallene inzwischen erholt hat", async () => {
    const kontoC = (await bank.createAccount(ACTOR, { name: "Steuern", iban: "DE75512108001245126199", purpose: "geschaeft" })).id;
    const id = await zustimmung("a", "b");
    const c = { uid: "c", iban: "DE75512108001245126199", name: "Steuern", bankAccountId: kontoC, syncedTo: null, identificationHash: "hash-c" };
    await sql`update bank_connections set accounts = accounts || ${JSON.stringify([c])}::jsonb where id = ${id}`;
    await taeglich("2026-11-30");
    for (const [uid, tag] of [
      ["a", "2026-12-01"],
      ["b", "2026-12-02"],
      ["c", "2026-12-03"],
    ] as const) {
      stoerung.set(uid, 400);
      await taeglich(tag);
    }
    expect(await melden("2026-12-03")).toEqual(["Testbank fehler 2026-12-01"]);
    stoerung.delete("a");
    await taeglich("2026-12-04");
    expect(await melden("2026-12-04")).toEqual([]);
    await taeglich("2026-12-05");
    expect(await melden("2026-12-05")).toEqual(["Testbank fehler 2026-12-03"]);
  });

  it("meldet eine widerrufene Zustimmung sofort, wenn ein Konto schon seit zwei Tagen stockt", async () => {
    await zustimmung("a", "b");
    await taeglich("2026-11-30");
    stoerung.set("a", 400);
    await taeglich("2026-12-01", "2026-12-02");
    expect(await melden("2026-12-02")).toEqual([]);
    stoerung.set("a", 401);
    await taeglich("2026-12-03");
    expect(await melden("2026-12-03")).toEqual(["Testbank abgelaufen 2026-12-01"]);
  });

  it("meldet sie nicht noch einmal, wenn das zuletzt ausgefallene Konto danach stillgelegt wird", async () => {
    await zustimmung("a", "b");
    await taeglich("2026-11-30");
    stoerung.set("a", 400);
    await taeglich("2026-12-01", "2026-12-02", "2026-12-03");
    expect(await melden("2026-12-03")).toEqual(["Testbank fehler 2026-12-01"]);
    stoerung.set("a", 401);
    await taeglich("2026-12-04");
    expect(await melden("2026-12-06")).toEqual(["Testbank abgelaufen 2026-12-01"]);
    await sql`update bank_accounts set closed_on = '2026-12-05' where id = ${kontoB}`;
    expect(await melden("2026-12-07")).toEqual([]);
  });

  it("nennt nicht geholte Konten im Abrufprotokoll mit ihrem heutigen Namen", async () => {
    await zustimmung("a", "b");
    await sql`update bank_accounts set name = 'Umbenannt' where id = ${kontoB}`;
    stoerung.set("a", 503);
    await taeglich("2026-12-01");
    const [lauf] = await sql`select bezug from abruf_laeufe`;
    expect(lauf!.bezug).toEqual([
      { art: "konto_offen", kontoId: kontoA, kontoName: "Geschäftskonto" },
      { art: "konto_offen", kontoId: kontoB, kontoName: "Umbenannt" },
    ]);
  });

  it("erkennt einen Zugang, den Haben nicht entschlüsseln kann, obwohl an der Verbindung kein Fehler steht (FinTS, Vivid)", async () => {
    await sql`insert into fints_connections (bank_name, bank_code, url, login, ciphertext, status, accounts)
      values ('Beispielkasse', '50010517', 'https://bank.example', 'max', ${Buffer.from("x")}, 'aktiv', ${JSON.stringify(konten("a"))}::jsonb)`;
    await sql`insert into vivid_connections (ciphertext, status, accounts) values (${Buffer.from("x")}, 'aktiv', ${JSON.stringify(konten("b"))}::jsonb)`;
    await taeglich("2026-12-01", "2026-12-02", "2026-12-03");
    expect(await sql`select last_error from fints_connections union all select last_error from vivid_connections`).toEqual([
      { last_error: null },
      { last_error: null },
    ]);
    expect(await seit("2026-12-02")).toEqual([]);
    expect(await seit("2026-12-03")).toEqual(["Beispielkasse fehler 2026-12-01", "Vivid fehler 2026-12-01"]);
  });

  it("wertet Läufe von vor dem Update, die ihre fehlenden Konten nicht nennen: gescheiterte zählen, teilweise nicht", async () => {
    const id = await zustimmung("a", "b");
    const zeile = (
      tag: string,
      ergebnis: string,
    ) => sql`insert into abruf_laeufe (anbieter, verbindung_id, verbindung_name, ausloeser, gestartet_am, beendet_am, ergebnis, meldung)
      values ('bank', ${id}, 'Testbank', 'zeitplan', ${`${tag}T07:00:00Z`}, ${`${tag}T07:00:00Z`}, ${ergebnis}, 'Meldung')`;
    await zeile("2026-12-01", "teilweise");
    expect(await seit("2026-12-09")).toEqual([]);
    await zeile("2026-12-02", "fehler");
    expect(await seit("2026-12-09")).toEqual(["Testbank fehler 2026-12-02"]);
  });
});
