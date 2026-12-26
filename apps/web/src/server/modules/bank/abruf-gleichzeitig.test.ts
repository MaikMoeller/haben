import { generateKeyPairSync } from "node:crypto";
import { EnableBankingClient, type VividClient } from "@haben/import";
import { type FintsTestbank, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sperrtest } from "../../testdaten/test-banksperren.ts";
import { abrufLaeuft } from "./abruf-sperre.ts";
import { verbindenMitAllen } from "./test-eb-wahl.ts";

const ACTOR = "test-user";
const PRODUKT = "HABENTESTPRODUKT01";
const LAEUFT = "Diese Verbindung wird gerade abgerufen. Versuche es gleich noch einmal.";
const IBAN_EB = "DE12500105170648489890";
const IBAN_EB_2 = "DE75512108001245126199";
const IBAN_VIVID = "DE89370400440532013000";
const IBAN_FINTS = "DE02120300000000202051";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
/** Der stündliche Hintergrundlauf einen Tag später: Der letzte Abruf ist mehr als 20 Stunden her */
const TAG_SPAETER = "1 day";

/** Bank, die ihre Antwort zurückhält, bis der Test sie freigibt */
function tor() {
  const zustand = { anfragen: 0, frei: Promise.resolve(), freigeben: () => {} };
  return {
    zustand,
    async durch() {
      zustand.anfragen++;
      await zustand.frei;
    },
    halten() {
      zustand.anfragen = 0;
      zustand.frei = new Promise<void>((resolve) => (zustand.freigeben = resolve));
    },
    freigeben: () => zustand.freigeben(),
    gefragt: () => vi.waitFor(() => expect(zustand.anfragen).toBeGreaterThan(0), { timeout: 10_000 }),
  };
}

describe.skipIf(!testDatabaseUrl)("Je Bankverbindung ein Abruf zur selben Zeit (Postgres, #4046)", () => {
  let bank: typeof import("./index.ts");
  let sql: postgres.Sql;
  let fintsBank: FintsTestbank;
  const eb = tor();
  const vivid = tor();
  /** Konten, die Enable Banking und Vivid melden */
  const ibans = { eb: [IBAN_EB, IBAN_EB_2], vivid: [IBAN_VIVID] };

  const ebFetch = (async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/aspsps")
      return json({ aspsps: [{ name: "Beispielbank", country: "DE", maximum_consent_validity: 90 * 86400, psu_types: ["business"] }] });
    if (pathname === "/auth") return json({ url: "https://bank.example/login", authorization_id: "a1" });
    if (pathname === "/sessions") {
      const konto = (nr: number, iban: string) => ({
        uid: `uid-${nr}`,
        account_id: { iban },
        identification_hash: `hash-${nr}`,
        name: `Konto ${nr}`,
        currency: "EUR",
      });
      const access = { valid_until: new Date(Date.now() + 80 * 86_400_000).toISOString() };
      return json({ session_id: "sess-1", access, accounts: ibans.eb.map((iban, i) => konto(i + 1, iban)) });
    }
    if (pathname.endsWith("/balances")) return json({ balances: [] });
    await eb.durch();
    return json({ transactions: [], continuation_key: null });
  }) as typeof fetch;

  const vividClient: VividClient = {
    ping: async () => {},
    accounts: async () => {
      await vivid.durch();
      return ibans.vivid.map((iban, i) => ({
        id: `v${i + 1}`,
        name: "Hauptkonto",
        currency: "EUR",
        state: "active",
        account_details: [{ iban, bic: null, type: "local" }],
      }));
    },
    transactions: async () => [],
  };

  const eineZeile = async (abfrage: Promise<postgres.RowList<postgres.Row[]>>) => (await abfrage)[0]!;
  const laeufe = async (id: string) => (await sql`select ausloeser from abruf_laeufe where verbindung_id = ${id} order by ausloeser`).map((l) => l.ausloeser);
  const anmeldungen = () => fintsBank.zustand.anfragen.filter((a) => a.segmente.includes("HKIDN")).length;

  /** Anmeldung bei Enable Banking bis zur Rückleitung der Bank */
  async function rueckleitungEb() {
    await bank.startConnection(ACTOR, { aspspName: "Beispielbank", country: "DE", psuType: "business" });
    const { state } = await eineZeile(sql`select state from bank_connections`);
    return () => bank.completeConnection(ACTOR, { state, code: "code-1" });
  }

  async function mitEnableBanking(uids?: string[]) {
    const rueckleitung = await (await rueckleitungEb())();
    await (uids ? bank.chooseConnectionAccounts(ACTOR, rueckleitung.connectionId, uids) : verbindenMitAllen(ACTOR, rueckleitung));
    await sql`update bank_connections set last_sync_at = now() - ${TAG_SPAETER}::interval`;
    await leeren(sql)`truncate abruf_laeufe`;
    return rueckleitung.connectionId;
  }

  async function mitVivid() {
    await bank.vividVerbinden(ACTOR, { apiKey: "vivid_sk_v1_testschluessel" });
    await sql`update vivid_connections set last_sync_at = now() - ${TAG_SPAETER}::interval`;
    await leeren(sql)`truncate abruf_laeufe`;
    return (await eineZeile(sql`select id from vivid_connections`)).id as string;
  }

  /** Verbindet den Zugang (auch neu); mit nur einem Konto entfällt die Wahl */
  async function fintsVerbinden(actor = ACTOR) {
    const wahl = await bank.fintsVerbinden(actor, { blz: "12030000", url: fintsBank.url, benutzer: "max", pin: "12345" });
    if (wahl.art !== "verfahren") throw new Error("Verfahren erwartet");
    return bank.fintsFortsetzen(actor, wahl.vorgang, { verfahren: 921 });
  }

  async function mitFints() {
    expect(await fintsVerbinden()).toMatchObject({ art: "fertig", ok: true });
    await sql`update fints_connections set last_sync_at = now() - ${TAG_SPAETER}::interval`;
    await leeren(sql)`truncate abruf_laeufe`;
    fintsBank.zustand.anfragen = [];
    return (await eineZeile(sql`select id from fints_connections`)).id as string;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    Object.assign(process.env, { ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: privateKey.replace(/\n/g, "\\n"), FINTS_PRODUKT_ID: PRODUKT });
    bank = await import("./index.ts");
    bank.setEnableBankingClientFactory((options) => new EnableBankingClient({ ...options, fetch: ebFetch }));
    bank.setVividClientFactory(() => vividClient);
    fintsBank = await startFintsTestbank({ produktId: PRODUKT, bankname: "Testbank", konten: [{ iban: IBAN_FINTS, nummer: "0000202051", name: "Girokonto" }] });
  });

  afterAll(async () => {
    await fintsBank?.schliessen();
    await sql?.end();
  });

  // Scheitert ein Test vorher, warten die folgenden sonst auf die angehaltene Bank
  afterEach(() => {
    eb.freigeben();
    vivid.freigeben();
  });

  beforeEach(async () => {
    Object.assign(fintsBank.zustand, { pins: ["12345"], scaBeiUmsaetzen: false, freigegeben: false });
    Object.assign(ibans, { eb: [IBAN_EB, IBAN_EB_2], vivid: [IBAN_VIVID] });
    await leeren(sql)`truncate bank_connections, vivid_connections, fints_connections, abruf_laeufe, bank_transactions, bank_imports, bank_accounts cascade`;
  });

  const wege = [
    {
      weg: "Enable Banking",
      bankTor: eb,
      verbinden: () => mitEnableBanking(["uid-1"]),
      vonHand: (id: string) => bank.syncConnection(ACTOR, id),
      zeitplan: () => bank.runDueBankSyncs(),
    },
    {
      weg: "Vivid",
      bankTor: vivid,
      verbinden: mitVivid,
      vonHand: (id: string) => bank.vividAbrufen(ACTOR, id),
      zeitplan: () => bank.runDueVividSyncs(),
    },
  ];

  it.each(wege)("$weg: Der tägliche Abruf überspringt eine Verbindung, die jemand gerade abruft, und nimmt sie beim nächsten Mal", async (w) => {
    const id = await w.verbinden();
    w.bankTor.halten();
    const hand = w.vonHand(id);
    await w.bankTor.gefragt();
    expect(await w.zeitplan()).toEqual({ synced: 0, added: 0, errors: [] });
    expect(w.bankTor.zustand.anfragen).toBe(1);
    w.bankTor.freigeben();
    await hand;
    expect(await laeufe(id)).toEqual(["hand"]);

    await sql`update bank_connections set last_sync_at = now() - ${TAG_SPAETER}::interval`;
    await sql`update vivid_connections set last_sync_at = now() - ${TAG_SPAETER}::interval`;
    expect(await w.zeitplan()).toMatchObject({ synced: 1, errors: [] });
  });

  it.each(wege)("$weg: „Jetzt abrufen“ meldet, dass der tägliche Abruf gerade läuft", async (w) => {
    const id = await w.verbinden();
    w.bankTor.halten();
    const zeitplan = w.zeitplan();
    await w.bankTor.gefragt();
    await expect(w.vonHand(id)).rejects.toThrow(LAEUFT);
    expect(w.bankTor.zustand.anfragen).toBe(1);
    w.bankTor.freigeben();
    expect(await zeitplan).toMatchObject({ synced: 1, errors: [] });
    expect(await laeufe(id)).toEqual(["zeitplan"]);
  });

  it("Enable Banking: „Konten wählen“ speichert die Wahl auch, während die Verbindung gerade abgerufen wird", async () => {
    const id = await mitEnableBanking(["uid-1"]);
    eb.halten();
    const zeitplan = bank.runDueBankSyncs();
    await eb.gefragt();
    const wahl = await bank.chooseConnectionAccounts(ACTOR, id, ["uid-1", "uid-2"]);
    expect(wahl).toMatchObject({ ok: true });
    expect(wahl.message).toContain("Beispielbank verbunden. Gerade läuft schon ein Abruf, hole die Umsätze danach mit „Jetzt abrufen“.");
    eb.freigeben();
    await zeitplan;
    expect((await eineZeile(sql`select accounts from bank_connections where id = ${id}`)).accounts.map((a: { uid: string }) => a.uid)).toEqual([
      "uid-1",
      "uid-2",
    ]);
  });

  it("FinTS: Zwei Abrufe zugleich melden sich einmal bei der Bank an", async () => {
    const id = await mitFints();
    await bank.fintsAbrufen(ACTOR, id);
    const einAbruf = anmeldungen();
    expect(einAbruf).toBeGreaterThan(0);

    const [erster, zweiter] = await Promise.allSettled([bank.fintsAbrufen(ACTOR, id), bank.fintsAbrufen("andere-person", id)]);
    expect(erster).toMatchObject({ status: "fulfilled", value: { art: "fertig", ok: true } });
    expect(zweiter).toMatchObject({ status: "rejected", reason: { message: LAEUFT } });
    expect(anmeldungen()).toBe(2 * einAbruf);
  });

  it("FinTS: Ein Abruf, der auf die Freigabe wartet, sperrt die Verbindung für andere und den täglichen Abruf bis zum Abbrechen", async () => {
    const id = await mitFints();
    fintsBank.zustand.scaBeiUmsaetzen = true;
    const tan = await bank.fintsAbrufen(ACTOR, id);
    if (tan.art !== "tan") throw new Error("TAN erwartet");
    const bisher = fintsBank.zustand.anfragen.length;
    expect(await bank.runDueFintsSyncs()).toEqual({ synced: 0, added: 0, errors: [] });
    await expect(bank.fintsAbrufen("andere-person", id)).rejects.toThrow(/^Diese Verbindung ruft gerade jemand anderes ab/);
    expect(fintsBank.zustand.anfragen).toHaveLength(bisher);

    bank.fintsVerwerfen(ACTOR, tan.vorgang);
    fintsBank.zustand.scaBeiUmsaetzen = false;
    expect(await bank.runDueFintsSyncs()).toMatchObject({ synced: 1, errors: [] });
  });

  it("FinTS: Wer die Seite neu lädt und seinen Schritt verliert, ruft gleich neu ab und beendet damit den alten Abruf", async () => {
    const id = await mitFints();
    fintsBank.zustand.scaBeiUmsaetzen = true;
    const alt = await bank.fintsAbrufen(ACTOR, id);
    if (alt.art !== "tan") throw new Error("TAN erwartet");
    fintsBank.zustand.scaBeiUmsaetzen = false;
    expect(await bank.fintsAbrufen(ACTOR, id)).toMatchObject({ art: "fertig", ok: true });
    await expect(bank.fintsAbrufen("andere-person", id)).resolves.toMatchObject({ art: "fertig", ok: true });
    fintsBank.zustand.freigegeben = true;
    await expect(bank.fintsFortsetzen(ACTOR, alt.vorgang, {})).rejects.toThrow(/abgelaufen oder unbekannt/);
  });

  it("FinTS: „Zugang ändern“ beendet einen Abruf, der auf eine andere Person wartet, und gibt „Jetzt abrufen“ damit frei", async () => {
    const id = await mitFints();
    fintsBank.zustand.scaBeiUmsaetzen = true;
    const alt = await bank.fintsAbrufen("andere-person", id);
    if (alt.art !== "tan") throw new Error("TAN erwartet");
    fintsBank.zustand.scaBeiUmsaetzen = false;
    expect(await fintsVerbinden()).toMatchObject({ art: "fertig", ok: true });
    expect(await bank.fintsAbrufen(ACTOR, id)).toMatchObject({ art: "fertig", ok: true });
    fintsBank.zustand.freigegeben = true;
    await expect(bank.fintsFortsetzen("andere-person", alt.vorgang, {})).rejects.toThrow(/abgelaufen oder unbekannt/);
  });

  it("FinTS: Lehnt die Bank die PIN bei „Jetzt abrufen“ ab, schickt der tägliche Abruf sie nicht noch einmal", async () => {
    await mitFints();
    await sql`insert into fints_connections (bank_name, bank_code, url, login, ciphertext, tan_method, accounts, last_sync_at)
      select 'Zweitbank', bank_code, url, login, ciphertext, tan_method, accounts, last_sync_at from fints_connections`;
    const ids = (await sql`select id from fints_connections`).map((c) => c.id as string);
    const halt = fintsBank.naechsteAnhalten();
    const zeitplan = bank.runDueFintsSyncs();
    await halt.gefragt;
    // Der tägliche Abruf hängt an der ersten Verbindung und hat die andere noch vor sich
    const andere = ids.find((id) => !abrufLaeuft(id))!;
    fintsBank.zustand.pins = [];
    expect(await bank.fintsAbrufen(ACTOR, andere)).toMatchObject({ art: "fertig", ok: false });
    fintsBank.zustand.pins = ["12345"];
    halt.freigeben();
    expect(await zeitplan).toEqual({ synced: 1, added: 0, errors: [] });
    expect(await laeufe(andere)).toEqual(["hand"]);
  });

  it("FinTS: Auch der erste Abruf nach „Zugang ändern“ sperrt die Verbindung", async () => {
    const id = await mitFints();
    // let: beginnt in der Transaktion und endet erst nach ihr
    let verbinden: ReturnType<typeof fintsVerbinden> | undefined;
    await sql.begin(async (tx) => {
      // Der Abruf bleibt beim Speichern der Umsätze stehen
      await tx`lock table bank_imports in share mode`;
      verbinden = fintsVerbinden();
      const wartet = () => sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`;
      await vi.waitFor(async () => expect(await wartet()).toHaveLength(1), { timeout: 10_000 });
      // Nicht über einen zweiten Abruf: Ohne die Sperre wartete er auf diese Transaktion, und der Test hinge
      expect(abrufLaeuft(id)).toBe(true);
    });
    expect(await verbinden).toMatchObject({ art: "fertig", ok: true });
  });

  it("FinTS: Weist Haben den neuen Abruf ab, bleibt der eigene wartende bestehen", async () => {
    const id = await mitFints();
    const halt = fintsBank.naechsteAnhalten();
    const anderer = bank.fintsAbrufen("andere-person", id);
    await halt.gefragt;
    // „Zugang ändern“ geht auch jetzt, und die Bank verlangt für den ersten Abruf eine Freigabe
    fintsBank.zustand.scaBeiUmsaetzen = true;
    const eigener = await fintsVerbinden();
    if (eigener.art !== "tan") throw new Error("TAN erwartet");
    await expect(bank.fintsAbrufen(ACTOR, id)).rejects.toThrow(LAEUFT);
    fintsBank.zustand.freigegeben = true;
    expect(await bank.fintsFortsetzen(ACTOR, eigener.vorgang, {})).toMatchObject({ art: "fertig", ok: true });
    halt.freigeben();
    expect(await anderer).toMatchObject({ art: "fertig", ok: true });
  });

  it("FinTS: Der tägliche Abruf nimmt eine neue Verbindung nicht vor deren erstem Abruf", async () => {
    // Das Konto kommt von Enable Banking: Zwischen Speichern und erstem Abruf beendet Haben dort die Zustimmung
    await mitEnableBanking(["uid-1"]);
    await sql`update bank_accounts set iban = ${IBAN_FINTS} where iban = ${IBAN_EB}`;
    eb.halten();
    const verbinden = fintsVerbinden();
    await eb.gefragt();
    expect(await bank.runDueFintsSyncs()).toEqual({ synced: 0, added: 0, errors: [] });
    eb.freigeben();
    expect(await verbinden).toMatchObject({ art: "fertig", ok: true });
  });

  it("Die Schreibweise der Kennung umgeht die Sperre nicht", async () => {
    // Postgres findet eine UUID auch in Großbuchstaben
    const id = await mitFints();
    fintsBank.zustand.scaBeiUmsaetzen = true;
    expect(await bank.fintsAbrufen("andere-person", id.toUpperCase())).toMatchObject({ art: "tan" });
    await expect(bank.fintsAbrufen(ACTOR, id)).rejects.toThrow(/^Diese Verbindung ruft gerade jemand anderes ab/);

    const vividId = await mitVivid();
    vivid.halten();
    const laeuft = bank.vividAbrufen(ACTOR, vividId);
    await vivid.gefragt();
    // Ohne die Sperre wartete der zweite Abruf auf die Bank: Er bekommt deshalb höchstens eine Sekunde
    const zweiter = bank.vividAbrufen(ACTOR, vividId.toUpperCase()).then(
      () => "abgerufen",
      (error: Error) => error.message,
    );
    expect(await Promise.race([zweiter, new Promise((resolve) => setTimeout(resolve, 1000, "wartet auf die Bank"))])).toMatch(LAEUFT);
    vivid.freigeben();
    expect(await laeuft).toMatchObject({ ok: true });
  });

  it("Vivid: Verbinden meldet keinen Fehler, wenn der tägliche Abruf die neue Verbindung schon abruft", async () => {
    // Das Konto kommt von Enable Banking: Zwischen Speichern und erstem Abruf beendet Haben dort die Zustimmung
    await mitEnableBanking(["uid-1"]);
    await sql`update bank_accounts set iban = ${IBAN_VIVID} where iban = ${IBAN_EB}`;
    eb.halten();
    const verbinden = bank.vividVerbinden(ACTOR, { apiKey: "vivid_sk_v1_testschluessel" });
    await eb.gefragt();
    vivid.halten();
    const zeitplan = bank.runDueVividSyncs();
    await vivid.gefragt();
    eb.freigeben();
    expect(await verbinden).toMatchObject({
      ok: true,
      neu: 0,
      meldung: "Vivid verbunden. Gerade läuft schon ein Abruf, hole die Umsätze danach mit „Jetzt abrufen“.",
    });
    vivid.freigeben();
    expect(await zeitplan).toMatchObject({ synced: 1, errors: [] });
  });

  it("Vivid nimmt ein Konto nicht wieder auf, das während des Abrufs zu FinTS gewechselt ist", async () => {
    ibans.vivid = [IBAN_VIVID, IBAN_FINTS];
    const id = await mitVivid();
    vivid.halten();
    const abruf = bank.vividAbrufen(ACTOR, id);
    await vivid.gefragt();
    expect(await fintsVerbinden()).toMatchObject({ art: "fertig", ok: true });
    vivid.freigeben();
    expect(await abruf).toMatchObject({ ok: true });
    const konten = async (zeile: Promise<postgres.Row>) => (await zeile).accounts.map((a: { iban: string }) => a.iban);
    expect(await konten(eineZeile(sql`select accounts from vivid_connections`))).toEqual([IBAN_VIVID]);
    expect(await konten(eineZeile(sql`select accounts from fints_connections`))).toEqual([IBAN_FINTS]);
  });

  it("Vivid wartet am Ende des Abrufs auf eine Übernahme, die gerade gespeichert wird", async () => {
    ibans.vivid = [IBAN_VIVID, IBAN_FINTS];
    const id = await mitVivid();
    vivid.halten();
    const abruf = bank.vividAbrufen(ACTOR, id);
    await vivid.gefragt();
    // Ohne Konten bei Vivid speichert der Abruf keine Umsätze: Sein erster Zugriff auf die Zeile ist der Abschluss
    ibans.vivid = [];
    await sql.begin(async (tx) => {
      await tx`update vivid_connections set accounts = accounts - 1`;
      vivid.freigeben();
      const wartet = () => tx`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`;
      await vi.waitFor(async () => expect(await wartet()).not.toHaveLength(0), { timeout: 10_000 });
    });
    expect(await abruf).toMatchObject({ ok: false });
    expect((await eineZeile(sql`select accounts from vivid_connections`)).accounts).toHaveLength(1);
  });

  // Jeder Weg nimmt der FinTS-Verbindung ihr Konto; ein Schreiben davor hält schon die Hash-Kette
  it.each([
    {
      weg: "Vivid verbinden",
      konten: { vivid: [IBAN_VIVID, IBAN_FINTS] },
      vorbereiten: async () => () => bank.vividVerbinden(ACTOR, { apiKey: "vivid_sk_v1_testschluessel" }),
    },
    {
      weg: "Konten wählen bei Enable Banking",
      konten: { eb: [IBAN_EB, IBAN_FINTS] },
      vorbereiten: async () => {
        const { connectionId } = await (await rueckleitungEb())();
        return () => bank.chooseConnectionAccounts(ACTOR, connectionId, ["uid-1", "uid-2"]);
      },
    },
    { weg: "Rückleitung mit einem Konto bei Enable Banking", konten: { eb: [IBAN_FINTS] }, vorbereiten: rueckleitungEb },
  ])("$weg verklemmt sich nicht mit einem endenden FinTS-Abruf", async ({ konten, vorbereiten }) => {
    const id = await mitFints();
    Object.assign(ibans, konten);
    const uebernehmen = await vorbereiten();
    fintsBank.zustand.scaBeiUmsaetzen = true;
    const tan = await bank.fintsAbrufen(ACTOR, id);
    if (tan.art !== "tan") throw new Error("TAN erwartet");
    // Abgelehnt speichert der Abruf keine Umsätze: Sein erster Zugriff auf die Zeile ist der Abschluss
    Object.assign(fintsBank.zustand, { pins: [], freigegeben: true });
    const zeile = (halter: postgres.TransactionSql) => halter`select id from fints_connections for update`;
    expect(await sperrtest(sql).gleichzeitig(zeile, () => bank.fintsFortsetzen(ACTOR, tan.vorgang, {}), uebernehmen)).toEqual([]);
    expect(await eineZeile(sql`select accounts, status from fints_connections`)).toEqual({ accounts: [], status: "fehler" });
  });

  it("Verschiedene Verbindungen blockieren sich nicht", async () => {
    const ids = { eb: await mitEnableBanking(["uid-1"]), vivid: await mitVivid(), fints: await mitFints() };
    eb.halten();
    const wartet = bank.syncConnection(ACTOR, ids.eb);
    await eb.gefragt();
    expect(await bank.vividAbrufen(ACTOR, ids.vivid)).toMatchObject({ ok: true });
    expect(await bank.fintsAbrufen(ACTOR, ids.fints)).toMatchObject({ art: "fertig", ok: true });
    eb.freigeben();
    expect(await wartet).toMatchObject({ error: null });
  });

  it("Nach einem Neustart mitten im Abruf ist die Verbindung frei", async () => {
    const id = await mitVivid();
    vivid.halten();
    const abgebrochen = bank.vividAbrufen(ACTOR, id);
    await vivid.gefragt();
    // Neuer Prozess: Module neu geladen, Speicher leer; in der Datenbank steht nur, was der alte bis dahin geschrieben hat
    const alt = globalThis as Record<symbol, unknown>;
    const key = Symbol.for("haben.bankabrufe");
    const speicher = alt[key];
    delete alt[key];
    vi.resetModules();
    const neu = await import("./index.ts");
    neu.setVividClientFactory(() => ({ ...vividClient, accounts: async () => [] }));
    expect(await neu.runDueVividSyncs()).toMatchObject({ synced: 1 });
    alt[key] = speicher;
    vivid.freigeben();
    await abgebrochen;
  });
});
