import { EnableBankingApiError, type EbTransaction, type EnableBankingClient } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Meldet die Bank einen Eingang (CRDT) mit negativem Betrag, widersprechen sich Richtung und Vorzeichen (#4212). Haben übernimmt
 * dann aus dem Abruf dieses Kontos nichts; die anderen Konten der Verbindung laufen weiter.
 */
const ACTOR = "test-user";
const IBAN_A = "DE12500105170648489890";
const IBAN_B = "DE02120300000000202051";
const negativ = (umsatz: string) => `Geschäftskonto: Negativer Betrag „-5.00“ bei einem Eingang (${umsatz} r2 vom 21.10.2026); nichts gespeichert.`;

const umsatz = (ref: string, tag: string, richtung: "CRDT" | "DBIT", amount: string, status = "BOOK"): EbTransaction => ({
  entry_reference: ref,
  status,
  transaction_amount: { currency: "EUR", amount },
  credit_debit_indicator: richtung,
  booking_date: tag,
  value_date: tag,
  debtor: { name: "Beispiel GmbH" },
  creditor: { name: "Beispiel GmbH" },
  remittance_information: ["Rücknahme Geheimwort"],
});

describe.skipIf(!testDatabaseUrl)("Eingang mit negativem Betrag im Abruf über Enable Banking (#4212, Postgres)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  let kontoA = "";
  let verbindung = "";
  const api = { umsaetze: {} as Record<string, EbTransaction[]>, saldo: "", abgefragt: [] as string[], ausfall: "" };

  const ebClient = () =>
    ({
      transactions: async (uid: string, von: string, bis: string) => {
        if (uid === "a") api.abgefragt.push(von);
        if (uid === api.ausfall) throw new EnableBankingApiError("HTTP 500", 500, "/transactions");
        return (api.umsaetze[uid] ?? []).filter((t) => t.booking_date! >= von && t.booking_date! <= bis);
      },
      balances: async () => [{ balance_amount: { currency: "EUR", amount: api.saldo }, balance_type: "CLBD" }],
    }) as unknown as EnableBankingClient;

  const uhr = (tag: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${tag}T10:00:00Z`), shouldAdvanceTime: true });
  const abrufen = (tag: string) => {
    uhr(tag);
    return bank.syncConnection(ACTOR, verbindung, tag);
  };
  const betraege = async (iban: string) =>
    (
      await sql`select t.amount::int as betrag from bank_transactions t join bank_accounts a on a.id = t.bank_account_id where a.iban = ${iban} order by t.booking_date`
    ).map((r) => r.betrag);
  /** Kontostand, Importe, Vormerkungen und Abrufstand von Konto A: nichts davon darf ein abgelehnter Abruf ändern */
  const standA = async () => ({
    konto: (await bank.listAccounts()).find((a) => a.iban === IBAN_A),
    vorgemerkt: (await bank.listVormerkungen([kontoA], "offen", "")).map((v) => [v.bookingDate, v.amount]),
    importe: (await sql`select count(*)::int as n from bank_imports where bank_account_id = ${kontoA}`)[0]!.n,
    abrufstand: (await bank.listConnections())[0]!.accounts.find((a) => a.bankAccountId === kontoA),
  });
  const meldungen = async () => (await sql`select ergebnis, meldung from abruf_laeufe order by id desc limit 1`)[0];

  beforeAll(async () => {
    sql = await setupTestDb();
    Object.assign(process.env, { ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: "unbenutzt" });
    bank = await import("./index.ts");
    bank.setEnableBankingClientFactory(ebClient);
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  // Am 20.10. holt Haben beide Konten: ein gebuchter und ein vorgemerkter Umsatz in A, einer in B
  beforeEach(async () => {
    await leeren(sql)`truncate bank_pending_transactions, import_sources, bank_connections, bank_transactions, bank_imports, bank_accounts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'ist', 'SKR03')`;
    kontoA = (await bank.createAccount(ACTOR, { name: "Geschäftskonto", iban: IBAN_A, purpose: "geschaeft" })).id;
    const kontoB = (await bank.createAccount(ACTOR, { name: "Rücklagen", iban: IBAN_B, purpose: "geschaeft" })).id;
    const { encrypt } = await import("../../crypto.ts");
    const accounts = [
      { uid: "a", iban: IBAN_A, name: "Geschäftskonto", bankAccountId: kontoA, syncedTo: null, identificationHash: "hash-a" },
      { uid: "b", iban: IBAN_B, name: "Rücklagen", bankAccountId: kontoB, syncedTo: null, identificationHash: "hash-b" },
    ];
    const [row] = await sql`insert into bank_connections (aspsp_name, aspsp_country, psu_type, status, ciphertext, accounts, valid_until)
      values ('Testbank', 'DE', 'business', 'aktiv', ${encrypt(Buffer.from("sitzung"))}, ${JSON.stringify(accounts)}::jsonb, '2027-03-31') returning id`;
    verbindung = row!.id;
    Object.assign(api, {
      saldo: "100.00",
      abgefragt: [],
      ausfall: "",
      umsaetze: {
        a: [umsatz("r1", "2026-10-19", "CRDT", "100.00"), umsatz("r2", "2026-10-20", "DBIT", "8.00", "PDNG")],
        b: [umsatz("b1", "2026-10-19", "CRDT", "7.00")],
      },
    });
    expect((await abrufen("2026-10-20")).error).toBeNull();
  });

  it.each([
    ["BOOK", negativ("Umsatz")],
    ["PDNG", negativ("vorgemerkter Umsatz")],
  ])("übernimmt mit Status %s für dieses Konto nichts, nennt den Umsatz im Abrufprotokoll und ruft die anderen Konten ab", async (status, meldung) => {
    const vorher = await standA();
    api.umsaetze.a = [
      umsatz("r1", "2026-10-19", "CRDT", "100.00"),
      umsatz("r2", "2026-10-21", "CRDT", "-5.00", status),
      umsatz("r3", "2026-10-21", "DBIT", "9.00"),
    ];
    api.umsaetze.b!.push(umsatz("b2", "2026-10-21", "DBIT", "-5.00"));
    api.saldo = "86.00";

    expect(await abrufen("2026-10-21")).toMatchObject({ added: 1, error: meldung, konflikt: true });
    expect(await standA()).toEqual(vorher);
    expect(await betraege(IBAN_A)).toEqual([10000]);
    expect(await betraege(IBAN_B)).toEqual([700, -500]);
    const lauf = await meldungen();
    expect(lauf).toMatchObject({ ergebnis: "teilweise", meldung: expect.stringContaining(meldung) });
    expect(lauf!.meldung).not.toMatch(/Geheimwort|Beispiel/);
  });

  it("nennt den Umsatz auch, wenn danach der Abruf des nächsten Kontos scheitert", async () => {
    api.umsaetze.a = [umsatz("r2", "2026-10-21", "CRDT", "-5.00")];
    api.ausfall = "b";
    const fehler = `${negativ("Umsatz")} Abruf fehlgeschlagen: HTTP 500`;
    expect(await abrufen("2026-10-21")).toMatchObject({ error: fehler, konflikt: false });
    expect(await meldungen()).toMatchObject({ ergebnis: "fehler", meldung: fehler });
    expect((await bank.listConnections())[0]!.lastError).toBe(fehler);
  });

  it("holt alles nach, sobald die Bank den Umsatz richtig liefert", async () => {
    api.umsaetze.a = [umsatz("r2", "2026-10-21", "CRDT", "-5.00")];
    await abrufen("2026-10-21");
    api.umsaetze.a = [umsatz("r2", "2026-10-21", "DBIT", "5.00"), umsatz("r3", "2026-10-22", "CRDT", "3.00")];
    expect(await abrufen("2026-11-15")).toMatchObject({ error: null });
    // Sieben Tage vor dem letzten gelungenen Abruf, nicht vor dem abgelehnten
    expect(api.abgefragt.slice(1)).toEqual(["2026-10-13", "2026-10-13"]);
    expect(await betraege(IBAN_A)).toEqual([10000, -500, 300]);
  });

  // Der Weg aus docs/bank.md, „Wenn etwas schiefgeht“
  it("geht nach einer Datei über den Tag des Umsatzes weiter", async () => {
    api.umsaetze.a = [umsatz("r2", "2026-10-21", "CRDT", "-5.00"), umsatz("r3", "2026-10-23", "CRDT", "3.00")];
    expect((await abrufen("2026-10-23")).error).toBe(negativ("Umsatz"));
    const { db } = await import("../../db/index.ts");
    const datei = {
      format: "camt053" as const,
      accountIban: IBAN_A,
      currency: "EUR",
      transactions: [{ bookingDate: "2026-10-21", amount: -500, currency: "EUR", counterpartyName: "Beispiel GmbH", purpose: "Rücknahme", index: 0 }],
      periodFrom: "2026-10-21",
      periodTo: "2026-10-22",
      warnings: [],
    };
    await db.transaction((tx) => bank.storeStatement(tx, datei, { filename: "auszug.xml", sha256: "datei" }, kontoA, "trotzdem"));
    expect((await abrufen("2026-10-24")).error).toBeNull();
    expect(await betraege(IBAN_A)).toEqual([10000, -500, 300]);
  });
});
