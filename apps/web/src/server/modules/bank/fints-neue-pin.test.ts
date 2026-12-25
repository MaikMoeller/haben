import { type FintsTestbank, type FintsTestbankUmsatz, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const PRODUKT = "HABENTESTPRODUKT01";
const ACTOR = "test-user";
const IBAN_A = "DE02120300000000202051";
const IBAN_B = "DE12500105170648489890";
const ALT = "12345";
const NEU = "67890";

/**
 * „Zugang ändern“, während ein Abruf derselben Verbindung noch auf die Freigabe in der App wartet (#4045): Danach gilt der
 * neue Zugang, gleich wie der alte Abruf ausgeht.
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

  /** „Jetzt abrufen“, bis die Bank die Freigabe verlangt; der Rückgabewert gibt sie und lässt den Abruf zu Ende laufen */
  async function wartenderAbruf() {
    bank.zustand.scaBeiUmsaetzen = true;
    const tan = await abruf.fintsAbrufen(ACTOR, (await verbindung()).id, "2026-10-22");
    if (tan.art !== "tan") throw new Error("TAN erwartet");
    bank.zustand.scaBeiUmsaetzen = false;
    return () => {
      bank.zustand.freigegeben = true;
      return vorgang.vorgangFortsetzen(ACTOR, tan.vorgang, {});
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
    Object.assign(bank.zustand, { pins: [ALT], scaBeiUmsaetzen: false, freigegeben: false });
    await leeren(sql)`truncate fints_connections, abruf_laeufe, bank_transactions, bank_imports, bank_accounts cascade`;
    await verbinden(ALT, [IBAN_A, IBAN_B]);
  });

  it("behält die neue PIN, wenn der alte Abruf danach gelingt", async () => {
    const freigeben = await wartenderAbruf();
    bank.zustand.pins = [ALT, NEU];
    await verbinden(NEU, [IBAN_A, IBAN_B]);
    const geaendert = await zugang();
    expect(geaendert).toMatchObject({ pin: NEU, status: "aktiv" });

    umsaetze[IBAN_A]!.push({ tag: "2026-10-22", betrag: "250,00", name: "Kunde AG", zweck: "RE-2026-0050", ref: "A2" });
    // Die Umsätze des alten Abrufs gehen nicht verloren
    expect(await freigeben()).toMatchObject({ art: "fertig", ok: true, neu: 1 });
    expect(await zugang()).toEqual(geaendert);
    umsaetze[IBAN_A]!.pop();

    // Der nächste Abruf meldet sich mit der neuen PIN an, die Bank nimmt nur noch sie
    bank.zustand.pins = [NEU];
    expect(await abruf.fintsAbrufen(ACTOR, (await verbindung()).id, "2026-10-23")).toMatchObject({ art: "fertig", ok: true });
  });

  it("behält die neue PIN und den Status, wenn die Bank den alten Abruf ablehnt", async () => {
    const freigeben = await wartenderAbruf();
    bank.zustand.pins = [NEU];
    await verbinden(NEU, [IBAN_A, IBAN_B]);
    const geaendert = await zugang();

    expect(await freigeben()).toMatchObject({ art: "fertig", ok: false });
    expect(await zugang()).toEqual(geaendert);
    expect(geaendert).toMatchObject({ pin: NEU, status: "aktiv", fehler: null });
  });

  it("nimmt bei gleicher PIN ein abgewähltes Konto nicht wieder auf", async () => {
    const freigeben = await wartenderAbruf();
    await verbinden(ALT, [IBAN_A]);
    const geaendert = await zugang();

    expect(await freigeben()).toMatchObject({ art: "fertig", ok: true });
    expect(await zugang()).toEqual(geaendert);
    expect(geaendert.konten).toEqual([[IBAN_A, "2026-10-21"]]);
  });

  /** Der alte Abruf endet abgelehnt, während eine Transaktion die Zeile mit dieser PIN neu verschlüsselt, aber noch nicht fertig ist */
  async function abschlussNebenAenderung(pin: string) {
    const freigeben = await wartenderAbruf();
    const { bankdaten } = geheim.fintsGeheimnisLesen((await verbindung()).ciphertext);
    // Abgelehnt speichert der Abruf keine Umsätze: Sein erster Zugriff auf die Zeile ist der Abschluss
    bank.zustand.pins = [NEU];
    // let: der Abschluss beginnt in der Transaktion und endet erst nach ihr
    let abschluss: ReturnType<typeof freigeben> | undefined;
    await sql.begin(async (tx) => {
      await tx`update fints_connections set ciphertext = ${geheim.fintsGeheimnisVerschluesseln({ pin, bankdaten })}`;
      abschluss = freigeben();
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

  it("legt eine getrennte Verbindung nicht wieder an", async () => {
    const freigeben = await wartenderAbruf();
    await fints.removeFintsConnection(ACTOR, (await verbindung()).id);
    expect(await freigeben()).toMatchObject({ art: "fertig", ok: true });
    expect(await sql`select id from fints_connections`).toHaveLength(0);
  });

  it("schreibt ohne geänderten Zugang alles wie bisher, auch wenn dazwischen ein anderer Abruf fertig wurde", async () => {
    const freigeben = await wartenderAbruf();
    const vorher = await zugang();
    bank.zustand.scaBeiUmsaetzen = true;
    // Der tägliche Abruf bekommt keine Freigabe und setzt „tan“
    await abruf.runDueFintsSyncs(new Date(Date.now() + 2 * 86_400_000));
    expect(await zugang()).toMatchObject({ pin: ALT, kundensystem: vorher.kundensystem, status: "tan" });
    bank.zustand.scaBeiUmsaetzen = false;

    expect(await freigeben()).toMatchObject({ art: "fertig", ok: true });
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
