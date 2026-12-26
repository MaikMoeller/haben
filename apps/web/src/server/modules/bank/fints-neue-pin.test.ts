import { type FintsTestbank, type FintsTestbankUmsatz, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sperrtest } from "../../testdaten/test-banksperren.ts";

const PRODUKT = "HABENTESTPRODUKT01";
const ACTOR = "test-user";
const IBAN_A = "DE02120300000000202051";
const IBAN_B = "DE12500105170648489890";
const IBAN_NEU = "DE75512108001245126199";
const ALT = "12345";
const NEU = "67890";

/**
 * „Zugang ändern“, während ein Abruf derselben Verbindung noch mit der Bank spricht (#4045): Danach gilt der neue Zugang,
 * gleich wie der alte Abruf ausgeht. Einen, der auf eine Freigabe wartet, beendet „Zugang ändern“ (abruf-gleichzeitig.test.ts).
 */
describe.skipIf(!testDatabaseUrl)("FinTS: Zugang während eines Abrufs ändern (Postgres)", () => {
  let fints: typeof import("./fints.ts");
  let abruf: typeof import("./fints-abruf.ts");
  let vorgang: typeof import("./fints-vorgang.ts");
  let geheim: typeof import("./fints-geheim.ts");
  let sql: postgres.Sql;
  let bank: FintsTestbank;
  const umsaetze: Record<string, FintsTestbankUmsatz[]> = {
    [IBAN_A]: [{ tag: "2026-10-05", betrag: "100,00", name: "Muster GmbH", zweck: "Rechnung RE-2026-0042", ref: "A1" }],
    [IBAN_B]: [{ tag: "2026-10-01", betrag: "5,00", name: "Bank", zweck: "Zinsen", ref: "B1" }],
  };

  /** Verbindet den Zugang (auch neu) mit pushTAN und ruft gleich ab */
  async function verbinden(pin: string, konten: string[]) {
    const wahl = await fints.fintsVerbinden(ACTOR, { blz: "12030000", url: bank.url, benutzer: "max", pin }, "2026-10-21");
    if (wahl.art !== "verfahren") throw new Error("Verfahren erwartet");
    const auswahl = await vorgang.vorgangFortsetzen(ACTOR, wahl.vorgang, { verfahren: 921 });
    if (auswahl.art !== "konten") throw new Error("Kontenwahl erwartet");
    expect(await vorgang.vorgangFortsetzen(ACTOR, auswahl.vorgang, { konten })).toMatchObject({ art: "fertig", ok: true });
  }

  /** „Jetzt abrufen“, dessen erste Anfrage an die Bank hängt; der Rückgabewert lässt den Abruf zu Ende laufen */
  async function laufenderAbruf() {
    const halt = bank.naechsteAnhalten();
    const laeuft = abruf.fintsAbrufen(ACTOR, (await verbindung()).id, "2026-10-22");
    await halt.gefragt;
    return () => {
      halt.freigeben();
      return laeuft;
    };
  }

  const verbindung = async () => (await sql`select * from fints_connections`)[0]!;

  /** Was „Zugang ändern“ hinterlässt */
  async function zugang() {
    const row = await verbindung();
    const { pin, bankdaten } = geheim.fintsGeheimnisLesen(row.ciphertext);
    return {
      pin,
      kundensystem: bankdaten.systemId,
      konten: row.accounts.map((a: { iban: string; syncedTo: string }) => [a.iban, a.syncedTo]),
      status: row.status,
      fehler: row.last_error,
      abgerufen: row.last_sync_at,
    };
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.FINTS_PRODUKT_ID = PRODUKT;
    bank = await startFintsTestbank({
      produktId: PRODUKT,
      bankname: "Testbank",
      konten: [
        { iban: IBAN_A, nummer: "0000202051", name: "Girokonto" },
        { iban: IBAN_B, nummer: "0648489890", name: "Tagesgeld" },
        { iban: IBAN_NEU, nummer: "1245126199", name: "Projektkonto" },
      ],
      umsaetze,
    });
    fints = await import("./fints.ts");
    abruf = await import("./fints-abruf.ts");
    vorgang = await import("./fints-vorgang.ts");
    geheim = await import("./fints-geheim.ts");
  });

  afterAll(async () => {
    await bank?.schliessen();
    await sql?.end();
  });

  beforeEach(async () => {
    bank.zustand.pins = [ALT];
    await leeren(sql)`truncate fints_connections, abruf_laeufe, bank_transactions, bank_imports, bank_accounts cascade`;
    await verbinden(ALT, [IBAN_A, IBAN_B]);
  });

  it("behält die neue PIN, wenn der alte Abruf danach gelingt", async () => {
    const weiterlaufen = await laufenderAbruf();
    bank.zustand.pins = [ALT, NEU];
    await verbinden(NEU, [IBAN_A, IBAN_B]);
    const geaendert = await zugang();
    expect(geaendert).toMatchObject({ pin: NEU, status: "aktiv" });

    umsaetze[IBAN_A]!.push({ tag: "2026-10-22", betrag: "250,00", name: "Kunde AG", zweck: "RE-2026-0050", ref: "A2" });
    // Die Umsätze des alten Abrufs gehen nicht verloren
    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: true, neu: 1 });
    expect(await zugang()).toEqual(geaendert);
    umsaetze[IBAN_A]!.pop();

    // Der nächste Abruf meldet sich mit der neuen PIN an, die Bank nimmt nur noch sie
    bank.zustand.pins = [NEU];
    expect(await abruf.fintsAbrufen(ACTOR, (await verbindung()).id, "2026-10-23")).toMatchObject({ art: "fertig", ok: true });
  });

  it("behält die neue PIN und den Status, wenn die Bank den alten Abruf ablehnt", async () => {
    const weiterlaufen = await laufenderAbruf();
    bank.zustand.pins = [NEU];
    await verbinden(NEU, [IBAN_A, IBAN_B]);
    const geaendert = await zugang();

    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: false });
    expect(await zugang()).toEqual(geaendert);
    expect(geaendert).toMatchObject({ pin: NEU, status: "aktiv", fehler: null });
  });

  it("nimmt bei gleicher PIN ein abgewähltes Konto nicht wieder auf", async () => {
    const weiterlaufen = await laufenderAbruf();
    await verbinden(ALT, [IBAN_A]);
    const geaendert = await zugang();

    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: true });
    expect(await zugang()).toEqual(geaendert);
    expect(geaendert.konten).toEqual([[IBAN_A, "2026-10-21"]]);
  });

  /** Der alte Abruf endet abgelehnt, während eine Transaktion die Zeile mit dieser PIN neu verschlüsselt, aber noch nicht fertig ist */
  async function abschlussNebenAenderung(pin: string) {
    const weiterlaufen = await laufenderAbruf();
    const { bankdaten } = geheim.fintsGeheimnisLesen((await verbindung()).ciphertext);
    // Abgelehnt speichert der Abruf keine Umsätze: Sein erster Zugriff auf die Zeile ist der Abschluss
    bank.zustand.pins = [NEU];
    // let: der Abschluss beginnt in der Transaktion und endet erst nach ihr
    let abschluss: ReturnType<typeof weiterlaufen> | undefined;
    await sql.begin(async (tx) => {
      await tx`update fints_connections set ciphertext = ${geheim.fintsGeheimnisVerschluesseln({ pin, bankdaten })}`;
      abschluss = weiterlaufen();
      const wartet = () => tx`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`;
      await vi.waitFor(async () => expect(await wartet()).not.toHaveLength(0), { timeout: 10_000 });
    });
    expect(await abschluss).toMatchObject({ art: "fertig", ok: false });
  }

  it("wartet auf einen neuen Zugang, der beim Abschluss gerade gespeichert wird", async () => {
    await abschlussNebenAenderung(NEU);
    expect(await zugang()).toMatchObject({ pin: NEU, status: "aktiv", fehler: null });
  });

  it("verliert das Ergebnis nicht, wenn ein anderer Abruf desselben Zugangs beim Abschluss gerade schreibt", async () => {
    await abschlussNebenAenderung(ALT);
    expect(await zugang()).toMatchObject({ pin: ALT, status: "fehler", fehler: expect.any(String) });
  });

  it("verklemmt sich nicht mit einem neuen Zugang, der ein Konto neu anlegt", async () => {
    const weiterlaufen = await laufenderAbruf();
    bank.zustand.pins = [NEU];
    // Beide warten auf das Änderungsprotokoll oder aufeinander: Wer die Verbindung erst nach dem neuen Konto sperrt, verklemmt sich
    const protokoll = (halter: postgres.TransactionSql) => halter`select pg_advisory_xact_lock(hashtext('haben.audit_chain'))`;
    expect(await sperrtest(sql).gleichzeitig(protokoll, () => verbinden(NEU, [IBAN_A, IBAN_NEU]), weiterlaufen)).toEqual([]);
    expect(await zugang()).toMatchObject({ pin: NEU, status: "aktiv", fehler: null });
  });

  it("nimmt ein Konto nicht wieder auf, das inzwischen eine andere Verbindung abruft", async () => {
    const weiterlaufen = await laufenderAbruf();
    const { withActor } = await import("../../db/actor.ts");
    const { kontenUebernehmen } = await import("./konto-uebernahme.ts");
    const [konto] = await sql`select id from bank_accounts where iban = ${IBAN_B}`;
    await withActor(ACTOR, (tx) => kontenUebernehmen(tx, new Set([konto!.id])));

    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: true });
    expect((await zugang()).konten).toEqual([[IBAN_A, "2026-10-22"]]);
  });

  it("legt eine getrennte Verbindung nicht wieder an", async () => {
    const weiterlaufen = await laufenderAbruf();
    await fints.removeFintsConnection(ACTOR, (await verbindung()).id);
    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: true });
    expect(await sql`select id from fints_connections`).toHaveLength(0);
  });

  it("schreibt ohne geänderten Zugang alles wie bisher, auch wenn er dazwischen neu verschlüsselt wurde", async () => {
    const weiterlaufen = await laufenderAbruf();
    const vorher = await zugang();
    const { id, ciphertext } = await verbindung();
    await sql`update fints_connections set ciphertext = ${geheim.fintsGeheimnisVerschluesseln(geheim.fintsGeheimnisLesen(ciphertext))} where id = ${id}`;
    expect(await weiterlaufen()).toMatchObject({ art: "fertig", ok: true });
    expect(await zugang()).toMatchObject({
      pin: ALT,
      kundensystem: vorher.kundensystem,
      status: "aktiv",
      fehler: null,
      konten: [
        [IBAN_A, "2026-10-22"],
        [IBAN_B, "2026-10-22"],
      ],
    });
  });
});
