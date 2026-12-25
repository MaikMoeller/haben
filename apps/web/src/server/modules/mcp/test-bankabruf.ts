import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { StripeApiError, type StripeClient, VividApiError, type VividClient } from "@haben/import";
import { type FintsTestbank, type FintsTestbankUmsatz, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { leeren, setupTestDb } from "../../test-db.ts";
import { today } from "../../today.ts";

/* Aufbau der Tests zum Bankabruf über den KI-Assistenten (#3886): nachgebaute Banken und Dienstleister, Token und Aufruf */

export const ACTOR = "test-user";
export const IBAN_EB = "DE12500105170648489890";
export const IBAN_FINTS = "DE02120300000000202051";
const IBAN_VIVID = "DE89370400440532013000";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Enable Banking mit einem Konto; `status` lässt den Umsatzabruf scheitern */
export function fakeEnableBanking() {
  const zustand = { status: 200, meldung: "abgelehnt", abrufe: 0, state: "" };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/aspsps")
      return json({ aspsps: [{ name: "Beispielbank", country: "DE", maximum_consent_validity: 90 * 86400, psu_types: ["business"] }] });
    if (pathname === "/auth") {
      zustand.state = (JSON.parse(String(init?.body)) as { state: string }).state;
      return json({ url: "https://bank.example/login", authorization_id: "a1" });
    }
    if (pathname === "/sessions")
      return json({
        session_id: "sess-1",
        access: { valid_until: new Date(Date.now() + 80 * 86_400_000).toISOString() },
        accounts: [{ uid: "uid-1", account_id: { iban: IBAN_EB }, identification_hash: "hash-1", name: "Geschäftskonto", currency: "EUR" }],
      });
    if (pathname.endsWith("/balances"))
      return json({ balances: [{ balance_amount: { currency: "EUR", amount: "250.00" }, balance_type: "CLBD", reference_date: today() }] });
    if (pathname.endsWith("/transactions")) {
      zustand.abrufe++;
      if (zustand.status !== 200) return json({ message: zustand.meldung }, zustand.status);
      const umsatz = {
        entry_reference: "e1",
        transaction_amount: { currency: "EUR", amount: "250.00" },
        credit_debit_indicator: "CRDT",
        status: "BOOK",
        booking_date: today(),
        value_date: today(),
        debtor: { name: "Nordwerk Software GmbH" },
        remittance_information: ["Rechnung RE-2026-0007"],
      };
      return json({ transactions: [umsatz], continuation_key: null });
    }
    return json({ message: "unbekannt" }, 404);
  }) as typeof fetch;
  return { fetchFn, zustand };
}

/** Vivid mit einem Konto; `abgelehnt` wirft wie ein widerrufener Schlüssel */
export function fakeVivid() {
  const zustand = { abgelehnt: false, abrufe: 0 };
  const client: VividClient = {
    ping: async () => {},
    accounts: async () => {
      zustand.abrufe++;
      if (zustand.abgelehnt) throw new VividApiError("HTTP 401 (unauthorized)", 401, "unauthorized", "/api/v1/accounts/current/list");
      return [{ id: "v1", name: "Hauptkonto", currency: "EUR", state: "active", account_details: [{ iban: IBAN_VIVID, bic: null, type: "local" }] }];
    },
    transactions: async () => [
      {
        id: "vt1",
        account_id: "v1",
        type: "card_payment",
        state: "completed",
        amount: "-12.50",
        currency: "EUR",
        show_at: `${today()}T00:00:00Z`,
        created_at: `${today()}T00:00:05Z`,
        merchant: { name: "Kaffee Beispiel", city: "Leipzig", country: "DE" },
        card: { last_4: "4242" },
      },
    ],
  };
  return { client, zustand };
}

/** Stripe mit einer Zahlung samt Gebühr; `abgelehnt` wirft wie ein widerrufener Schlüssel */
export function fakeStripe() {
  const zustand = { abgelehnt: false };
  const zeit = Math.floor(Date.now() / 1000) - 3600;
  const zahlung = {
    id: "txn_1",
    type: "charge",
    reporting_category: "charge",
    amount: 5000,
    fee: 150,
    net: 4850,
    currency: "eur",
    source: "ch_1",
    created: zeit,
    available_on: zeit,
    description: "Rechnung RE-2026-0042",
    status: "available",
  };
  const client = {
    accountId: async () => "acct_beispiel",
    balanceTransactions: async () => {
      if (zustand.abgelehnt) throw new StripeApiError("HTTP 401", 401, "/v1/balance_transactions");
      return [zahlung];
    },
  } as unknown as StripeClient;
  return { client, zustand };
}

/** Leitung zur Testbank, die Anfragen zurückhält, solange `halten` läuft: So lange spricht Haben mit der Bank */
async function fintsLeitung(ziel: () => string) {
  const zustand = { gehalten: 0, frei: Promise.resolve() as Promise<unknown> };
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    zustand.gehalten++;
    await zustand.frei;
    zustand.gehalten--;
    const antwort = await fetch(ziel(), { method: "POST", body: Buffer.concat(chunks).toString("utf8"), headers: { "content-type": "text/plain" } });
    response.writeHead(antwort.status, { "content-type": "text/plain" }).end(await antwort.text());
  });
  await new Promise<void>((fertig) => server.listen(0, "127.0.0.1", fertig));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/fints`, zustand, schliessen: () => new Promise((fertig) => server.close(fertig)) };
}

export type Scope = import("./index.ts").TokenScope;
type Verbindung = { verbindung: string; weg: string; konten: string[]; abgerufen: boolean; neu: number; meldung: string; hinweise: string[]; link: string };
type Antwort = { neu: number; verbindungen: Verbindung[] };

const PRODUKT = "HABENTESTPRODUKT01";
export const NEU: FintsTestbankUmsatz = { tag: today(), betrag: "-49,99", name: "Telekom", zweck: "Telefon Dezember", ref: "A2" };

interface Umgebung {
  sql: postgres.Sql;
  testbank: FintsTestbank;
  leitung: Awaited<ReturnType<typeof fintsLeitung>>;
  bank: typeof import("../bank/index.ts");
  mcp: typeof import("./index.ts");
  server: typeof import("./server.ts");
  /** Token mit haben:bankabruf */
  bearer: string;
}

const umsaetze: Record<string, FintsTestbankUmsatz[]> = { [IBAN_FINTS]: [] };
const eb = fakeEnableBanking();
const vivid = fakeVivid();

/** Datenbank, Module und nachgebaute Banken, einmal je Testdatei */
async function aufbauen(t: Umgebung) {
  t.sql = await setupTestDb();
  await t.sql`insert into "user"(id,name,email,role) values (${ACTOR}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  Object.assign(process.env, { FINTS_PRODUKT_ID: PRODUKT, ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: privateKey.replace(/\n/g, "\\n") });
  t.testbank = await startFintsTestbank({
    produktId: PRODUKT,
    bankname: "Testbank",
    konten: [{ iban: IBAN_FINTS, nummer: "0000202051", name: "Girokonto" }],
    umsaetze,
  });
  t.leitung = await fintsLeitung(() => t.testbank.url);
  t.mcp = await import("./index.ts");
  t.server = await import("./server.ts");
  t.bank = await import("../bank/index.ts");
  const { EnableBankingClient } = await import("@haben/import");
  t.bank.setEnableBankingClientFactory((options) => new EnableBankingClient({ ...options, fetch: eb.fetchFn }));
  t.bank.setVividClientFactory(() => vivid.client);
}

/** Stand vor jedem Test: leere Bankdaten, Banken antworten wieder */
async function zuruecksetzen(t: Umgebung) {
  t.server.resetRateLimitForTests();
  Object.assign(t.testbank.zustand, { scaBeiAnmeldung: false, scaBeiUmsaetzen: false, freigegeben: false, nichtErreichbar: false });
  Object.assign(eb.zustand, { status: 200, meldung: "abgelehnt", abrufe: 0 });
  Object.assign(vivid.zustand, { abgelehnt: false, abrufe: 0 });
  umsaetze[IBAN_FINTS] = [{ tag: today(), betrag: "100,00", name: "Muster GmbH", zweck: "Rechnung RE-2026-0042", ref: "A1" }];
  await leeren(
    t.sql,
  )`truncate mcp_calls, mcp_tokens, abruf_laeufe, allocations, bank_transactions, bank_imports, bank_connections, fints_connections, vivid_connections, psp_connections,
    bank_accounts, journal_lines, journal_entries, company cascade`;
  await t.sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland)
    values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY')`;
  await t.mcp.setMcpEnabled(ACTOR, true);
}

/** Meldet die Hooks an und gibt die Helfer zurück; `sql`, `testbank`, `bank`, `mcp` und `bearer` gibt es erst im Test */
export function bankabrufTest() {
  const t = {} as Umgebung;

  beforeAll(() => aufbauen(t), 30_000);

  afterAll(async () => {
    await t.leitung?.schliessen();
    await t.testbank?.schliessen();
    await t.sql?.end();
  });

  beforeEach(async () => {
    await zuruecksetzen(t);
    t.bearer = (await token(["haben:bankabruf"])).token;
  });

  const token = (scopes: Scope[]) => t.mcp.createMcpToken({ name: "Claude Code", days: 30, scopes }, new Date(), ACTOR);

  async function rpc(zugang: string, method: string, params: Record<string, unknown> = {}) {
    const request = new Request("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${zugang}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return (await (await t.server.handleMcpRequest(request, t.mcp.BANKABRUF_TOOLS)).json()) as {
      result?: Record<string, unknown>;
      error?: { message: string };
    };
  }

  async function aufruf(args: Record<string, unknown> = {}, zugang = t.bearer): Promise<{ antwort: Antwort | null; fehler: string | null }> {
    const { result, error } = await rpc(zugang, "tools/call", { name: "bankumsaetze_abrufen", arguments: args });
    if (error) return { antwort: null, fehler: error.message };
    const { isError, content } = result as { isError?: boolean; content: { text: string }[] };
    return isError ? { antwort: null, fehler: content[0]!.text } : { antwort: JSON.parse(content[0]!.text) as Antwort, fehler: null };
  }

  /** Der Abruf der einzigen Verbindung */
  async function eine(args: Record<string, unknown> = {}): Promise<Verbindung> {
    const { antwort, fehler } = await aufruf(args);
    expect(fehler).toBeNull();
    expect(antwort!.verbindungen).toHaveLength(1);
    return antwort!.verbindungen[0]!;
  }

  const fintsZugang = () => ({ blz: "12030000", url: t.leitung.url, benutzer: "max", pin: "12345" });

  /** Verbindet die Testbank; danach ist der erste Abruf lange genug her */
  async function fintsVerbinden(): Promise<string> {
    const wahl = await t.bank.fintsVerbinden(ACTOR, fintsZugang(), today());
    if (wahl.art !== "verfahren") throw new Error("Verfahren erwartet");
    expect(await t.bank.fintsFortsetzen(ACTOR, wahl.vorgang, { verfahren: 921 })).toMatchObject({ art: "fertig", ok: true });
    await gesternAbgerufen();
    return (await t.sql<{ id: string }[]>`select id from fints_connections`)[0]!.id;
  }

  async function ebVerbinden(): Promise<string> {
    await t.bank.startConnection(ACTOR, { aspspName: "Beispielbank", country: "DE", psuType: "business" });
    const { connectionId } = await t.bank.completeConnection(ACTOR, { state: eb.zustand.state, code: "code-1" });
    await gesternAbgerufen();
    return connectionId;
  }

  /** Verlegt alles bisher Abgerufene auf gestern, wie es am nächsten Tag aussähe */
  async function gesternAbgerufen() {
    await t.sql`update fints_connections set last_sync_at = now() - interval '1 day'`;
    await t.sql`update bank_connections set last_sync_at = now() - interval '1 day'`;
    await t.sql`update vivid_connections set last_sync_at = now() - interval '1 day'`;
    await t.sql`update psp_connections set last_sync_at = now() - interval '1 day'`;
    await leeren(t.sql)`truncate abruf_laeufe`;
    eb.zustand.abrufe = 0;
  }

  const zeilen = () => t.sql`select booking_date, amount, counterparty_name, purpose from bank_transactions order by amount, purpose`;
  const fintsStatus = async () => (await t.sql<{ status: string }[]>`select status from fints_connections`)[0]!.status;
  const kontoId = async (iban: string) => (await t.sql<{ id: string }[]>`select id from bank_accounts where iban = ${iban}`)[0]!.id;

  return Object.assign(t, {
    aufruf,
    eb,
    ebVerbinden,
    eine,
    fintsStatus,
    fintsVerbinden,
    fintsZugang,
    gesternAbgerufen,
    kontoId,
    rpc,
    token,
    umsaetze,
    vivid,
    zeilen,
  });
}
