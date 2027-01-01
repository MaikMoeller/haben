import { generateKeyPairSync } from "node:crypto";
import type { EtsyClient, GooglePlayClient, StripeClient, VividClient } from "@haben/import";
import { camtBericht, type FintsTestbank, startFintsTestbank } from "@haben/import/fints-testbank";
import { DrizzleQueryError } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

/*
 * Lehnt die Datenbank beim Abruf eine Abfrage ab, nennt die Meldung von Drizzle deren Parameter: Betrag, Name, IBAN und
 * Verwendungszweck. Nichts davon darf an die Verbindung, ins Abrufprotokoll oder ins Audit-Log, die niemand mehr ändern kann.
 */

const ACTOR = "test-user";
const IBAN = "DE02120300000000202051";
const IBAN_VIVID = "DE12500105170648489890";
const IBAN_EB = "DE75512108001245126199";
const HEUTE = today();
/** Ein Tag, den jeder Abruf noch holt */
const TAG = new Date(Date.parse(`${HEUTE}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
/** Der nächste Lauf des Zeitplans, auch nach einem Fehlschlag wieder fällig */
const SPAETER = new Date(Date.now() + 2 * 86_400_000);
const SEKUNDEN = Date.parse(`${TAG}T10:00:00Z`) / 1000;
const GEHEIM = /geheim|4711\.08|4711,08|(?<![0-9a-f.])471108(?![0-9a-f])|DE89370400440532013000|params:/i;

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const vividClient: VividClient = {
  ping: async () => {},
  accounts: async () => [
    { id: "konto", name: "Hauptkonto", currency: "EUR", state: "active", account_details: [{ iban: IBAN_VIVID, bic: null, type: "local" }] },
  ],
  transactions: async () => [
    {
      id: "u1",
      account_id: "konto",
      type: "card_payment",
      state: "completed",
      amount: "-4711.08",
      currency: "EUR",
      show_at: `${TAG}T10:00:00Z`,
      created_at: `${TAG}T10:00:05Z`,
      merchant: { name: "Geheimname", city: "Leipzig", country: "DE" },
      card: { last_4: "4242" },
    },
  ],
};

const etsyClient: EtsyClient = {
  ledger: async () => [
    {
      entry_id: 1,
      amount: 471108,
      currency: "EUR",
      ledger_type: "PAYMENT_GROSS",
      reference_type: "shop_payment",
      reference_id: "5000000001",
      created_timestamp: SEKUNDEN,
    },
  ],
  ordersFor: async () => new Map([["5000000001", "Geheimbestellung"]]),
  shop: async () => ({ shopId: "35160089", shopName: "Testshop" }),
  tokens: () => ({ accessToken: "gut", refreshToken: "erneuern", expiresAt: 4_000_000_000 }),
};

const stripeClient = {
  accountId: async () => "acct_beispiel",
  balanceTransactions: async () => [
    {
      id: "txn_1",
      amount: 471108,
      created: SEKUNDEN,
      currency: "eur",
      // Ein Zeilenumbruch reicht über die Zeile „params: …“ hinaus
      description: "Rechnung\nGeheimzweck",
      fee: 0,
      net: 471108,
      reporting_category: "charge",
      source: "ch_1",
      status: "available",
      type: "charge",
    },
  ],
} as unknown as StripeClient;

const googleClient: GooglePlayClient = {
  listEarnings: async () => [{ name: "earnings/earnings_202608_Geheim.zip", month: "2026-08", size: 5 }],
  download: async () => new Uint8Array([0x50, 0x4b, 3, 4, 8]),
};

const enableBanking = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const { pathname } = new URL(String(input));
  if (pathname === "/aspsps") return json({ aspsps: [{ name: "Testbank", country: "DE", maximum_consent_validity: 365 * 86400, psu_types: ["business"] }] });
  if (pathname === "/auth") return json({ url: "https://bank.example/login", authorization_id: "a1" });
  if (pathname === "/sessions" && init?.method === "POST")
    return json({
      session_id: "sess-1",
      access: { valid_until: "2099-12-31T00:00:00Z" },
      accounts: [{ uid: "uid-x", account_id: { iban: IBAN_EB }, identification_hash: "hash-x", name: "Geschäftskonto", currency: "EUR" }],
    });
  if (pathname.endsWith("/balances")) return json({ balances: [] });
  return json({
    transactions: [
      {
        entry_reference: "x1",
        transaction_amount: { currency: "EUR", amount: "4711.08" },
        credit_debit_indicator: "DBIT",
        status: "BOOK",
        booking_date: TAG,
        value_date: TAG,
        creditor: { name: "Geheimname" },
        creditor_account: { iban: "DE89370400440532013000" },
        remittance_information: ["Geheimzweck"],
      },
    ],
    continuation_key: null,
  });
}) as typeof fetch;

describe("Was als verratener Parameter zählt", () => {
  // Die Prüfung sieht auch den ganzen Audit-Eintrag, und „4711“ wie „de8937“ kommen in zufälligen IDs vor (#3901)
  it.each([
    "fccf2d77-8a3e-4711-a2f0-4f30f1c2b3a4",
    "0ade8937-8a3e-4b1d-a2f0-4f30f1c2b3a4",
    // Auch der Betrag in Cent ist eine Hexziffernfolge
    "0f471108-8a3e-4b1d-a2f0-4f30f1c2b3a4",
    "fccf2d77-8a3e-4b1d-a2f0-4f30f1471108",
    "471108ab-8a3e-4b1d-a2f0-4f30f1c2b3a4",
  ])("nicht die ID %s im Audit-Eintrag", (id) => {
    expect(`{"id": "${id}", "ergebnis": "fehler"}`).not.toMatch(GEHEIM);
  });

  it("nicht die Mikrosekunden eines Zeitstempels", () => {
    expect('{"beendet_am": "2026-12-24T10:00:00.471108+00:00"}').not.toMatch(GEHEIM);
  });

  it.each(["-4711.08", "-4711,08", "471108", "-471108", "DE89370400440532013000", "Geheimname", "params: x"])("%s aus den Testdaten", (wert) => {
    expect(`Failed query: insert into "bank_transactions" ${wert}`).toMatch(GEHEIM);
  });
});

describe.skipIf(!testDatabaseUrl)("Abruf, dessen Abfrage die Datenbank ablehnt (Postgres)", () => {
  let sql: postgres.Sql;
  let testbank: FintsTestbank;

  beforeAll(async () => {
    sql = await setupTestDb();
    Object.assign(process.env, {
      FINTS_PRODUKT_ID: "HABENTESTPRODUKT01",
      ENABLE_BANKING_APP_ID: "app-1",
      ENABLE_BANKING_KEY: PEM.replace(/\n/g, "\\n"),
    });
    testbank = await startFintsTestbank({
      produktId: "HABENTESTPRODUKT01",
      bankname: "Testbank",
      konten: [{ iban: IBAN, nummer: "0000202051", name: "Girokonto" }],
      umsaetze: { [IBAN]: [] },
    });
    testbank.zustand.camt = true;
    testbank.zustand.camtXml[IBAN] = [camtBericht(IBAN, { saldo: true })];
    await sql.unsafe("create function abfrage_ablehnen() returns trigger language plpgsql as $$ begin raise lock_not_available; end $$");
    // Schon hier laden: Unter Last dauert das länger als die Zeitgrenze des ersten Tests
    await Promise.all([import("../bank/fints.ts"), import("../bank/fints-abruf.ts")]);
  }, 60_000);

  afterAll(async () => {
    await sql?.unsafe("drop function if exists abfrage_ablehnen() cascade");
    await testbank?.schliessen();
    await sql?.end();
  });

  /** Während `lauf` lehnt die Datenbank in `tabelle` jede neue bzw. geänderte Zeile ab */
  async function abgelehnt<T>(ereignis: "insert" | "update", tabelle: string, lauf: () => Promise<T>): Promise<T> {
    await sql.unsafe(`create trigger abfrage_ablehnen before ${ereignis} on ${tabelle} for each row execute function abfrage_ablehnen()`);
    return lauf().finally(() => sql.unsafe(`drop trigger abfrage_ablehnen on ${tabelle}`));
  }

  /** Was der Abruf zurückgibt (der Scheduler schreibt es ins Log) und speichert, während `tabelle` jede neue Zeile ablehnt */
  async function spuren(verbindungen: string, abrufen: () => Promise<unknown>, tabelle = "bank_transactions") {
    const [vorher] = await sql`select (select coalesce(max(id), 0) from audit_log) as audit, (select coalesce(max(id), 0) from abruf_laeufe) as lauf`;
    const ergebnis = await abgelehnt("insert", tabelle, abrufen);
    const audit = await sql`select new_value::text as wert from audit_log where id > ${vorher!.audit} and table_name in ('abruf_laeufe', ${verbindungen})`;
    return {
      ergebnis: JSON.stringify(ergebnis),
      lastError: (await sql`select last_error from ${sql(verbindungen)}`).map((v) => v.last_error).join("\n"),
      laeufe: (await sql`select meldung from abruf_laeufe where id > ${vorher!.lauf}`).map((l) => l.meldung).join("\n"),
      audit: audit.map((a) => a.wert).join("\n"),
    };
  }

  /** Jede Stelle nennt die gescheiterte Abfrage, keine ihre Parameter */
  function ohneParameter(stellen: Record<string, string>) {
    for (const [stelle, text] of Object.entries(stellen)) {
      expect.soft(text, stelle).toContain("Failed query: insert into");
      expect.soft(text, stelle).not.toMatch(GEHEIM);
    }
  }

  /** Lässt sich die Verbindung selbst nicht schreiben, meldet das der Zeitplan, ebenfalls ohne Parameter */
  async function zeitplanOhneParameter(verbindungen: string, lauf: (now: Date) => Promise<{ errors: string[] }>) {
    const { errors } = await abgelehnt("update", verbindungen, () => lauf(SPAETER));
    expect(errors).toEqual([expect.stringContaining(`Failed query: update "${verbindungen}"`)]);
    expect(errors[0]).not.toMatch(GEHEIM);
  }

  it("FinTS: Protokoll und Audit-Log nennen die Abfrage ohne ihre Parameter", async () => {
    const { fintsVerbinden } = await import("../bank/fints.ts");
    const { vorgangFortsetzen } = await import("../bank/fints-vorgang.ts");
    const { runDueFintsSyncs } = await import("../bank/fints-abruf.ts");
    // Erster Tag des Kontos ist der Buchungstag, auch in den ersten Januartagen: Davor übernimmt FinTS nichts (#4626)
    const wahl = await fintsVerbinden(ACTOR, { blz: "12030000", url: testbank.url, benutzer: "max", pin: "12345", fetchFrom: TAG }, HEUTE);
    if (wahl.art !== "verfahren") throw new Error("Verfahren erwartet");
    expect(await vorgangFortsetzen(ACTOR, wahl.vorgang, { verfahren: 921 })).toMatchObject({ art: "fertig", ok: true });
    const umsatz = { tag: TAG, betrag: "-4711,08", name: "Geheimname", iban: "DE89370400440532013000", zweck: "Geheimzweck", ref: "R1" };
    testbank.zustand.camtXml[IBAN] = [camtBericht(IBAN, { saldo: true, buchungen: [umsatz] })];

    const s = await spuren("fints_connections", () => runDueFintsSyncs(SPAETER));
    // Bei FinTS bricht der ganze Lauf ab, die Verbindung bleibt ohne Fehler
    const { lastError, ...rest } = s;
    expect(lastError).toBe("");
    ohneParameter(rest);
  });

  it("Zahlungsdienstleister: auch die Verbindung nennt keine Parameter, selbst mit Zeilenumbruch", async () => {
    const { alsStripe } = await import("../zahlungsdienstleister/test-verbindung.ts");
    const stripe = alsStripe(await import("../zahlungsdienstleister/index.ts"));
    stripe.setStripeClientFactory(() => stripeClient);
    await stripe.saveStripeConnection(ACTOR, { apiKey: "rk_live_abcdefghijklmnop", fetchFrom: TAG });

    const s = await spuren("psp_connections", () => stripe.syncStripe(ACTOR, new Date()));
    ohneParameter(s);
    await zeitplanOhneParameter("psp_connections", stripe.runDueStripeSyncs);
  });

  it("Etsy", async () => {
    const etsy = await import("../etsy/index.ts");
    const bank = await import("../bank/index.ts");
    etsy.setEtsyClientFactory(() => etsyClient);
    await etsy.saveEtsyConnection(ACTOR, { keystring: "abc", sharedSecret: "gut", fetchFrom: TAG.slice(0, 7), sammelzeilen: true });
    await etsy.storeEtsySecret(ACTOR, { sharedSecret: "gut", ...etsyClient.tokens() }, { shopId: "35160089", shopName: "Testshop" });
    await bank.createProviderAccount(ACTOR, { name: "Etsy Payments", provider: "etsy" });

    const s = await spuren("etsy_connections", () => etsy.syncEtsy(ACTOR, new Date()));
    ohneParameter(s);
    await zeitplanOhneParameter("etsy_connections", etsy.runDueEtsySyncs);
  });

  it("Vivid", async () => {
    const { vividVerbinden } = await import("../bank/vivid.ts");
    const { runDueVividSyncs, setVividClientFactory } = await import("../bank/vivid-abruf.ts");
    setVividClientFactory(() => vividClient);

    const s = await spuren("vivid_connections", () => vividVerbinden(ACTOR, { apiKey: "vivid_sk_v1_testschluessel", fetchFrom: TAG }));
    ohneParameter(s);
    await zeitplanOhneParameter("vivid_connections", runDueVividSyncs);
  });

  it("Enable Banking", async () => {
    const { EnableBankingClient } = await import("@haben/import");
    const { setEnableBankingClientFactory } = await import("../bank/eb-zugang.ts");
    const { completeConnection, runDueBankSyncs, startConnection } = await import("../bank/bank-sync.ts");
    setEnableBankingClientFactory((o) => new EnableBankingClient({ ...o, fetch: enableBanking, sleep: async () => {} }));
    await startConnection(ACTOR, { aspspName: "Testbank", country: "DE", psuType: "business", fetchFrom: TAG });
    const [offen] = await sql`select state from bank_connections where status = 'wartet'`;

    const s = await spuren("bank_connections", () => completeConnection(ACTOR, { state: offen!.state, code: "c" }));
    ohneParameter(s);
    await zeitplanOhneParameter("bank_connections", runDueBankSyncs);
  });

  it("App-Stores (ohne Zeile im Abrufprotokoll)", async () => {
    const stores = await import("../stores/index.ts");
    stores.setStoreClientFactories({ googleplay: () => googleClient, appstore: () => ({ financeDetail: async () => null }) });
    const serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "haben@projekt.iam.gserviceaccount.com", private_key: PEM });
    await stores.saveStoreConnection(ACTOR, { store: "googleplay", bucket: "pubsite_prod_rev_1", serviceAccountJson, fetchFrom: "2026-08" });

    const { laeufe, ...s } = await spuren("store_connections", () => stores.syncStore(ACTOR, "googleplay"), "store_reports");
    expect(laeufe).toBe("");
    ohneParameter(s);
    await zeitplanOhneParameter("store_connections", stores.runDueStoreSyncs);
  });

  it("zeigt auch ältere Zeilen des Protokolls ohne die Parameter, bereinigte unverändert", async () => {
    const { listAbrufLaeufe } = await import("./index.ts");
    const { message } = new DrizzleQueryError('insert into "bank_transactions" ("purpose") values ($1)', ["Geheimzweck\nGeheimname"], new Error("abgelehnt"));
    const bereinigt = "Anmeldung abgelehnt (token: [entfernt]), bitte neu verbinden";
    for (const meldung of [message, bereinigt])
      await sql`insert into abruf_laeufe (anbieter, verbindung_name, ausloeser, gestartet_am, beendet_am, ergebnis, meldung)
        values ('bank', 'Testbank', 'zeitplan', now(), now(), 'fehler', ${meldung})`;
    const { eintraege } = await listAbrufLaeufe({ limit: 2 });
    expect(eintraege.map((e) => e.meldung)).toEqual([bereinigt, 'Failed query: insert into "bank_transactions" ("purpose") values ($1)']);
  });
});
