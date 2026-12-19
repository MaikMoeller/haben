import { camtBericht, type FintsTestbank, type FintsTestbankUmsatz, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const PRODUKT = "HABENTESTPRODUKT01";
const ACTOR = "test-user";
const IBAN = "DE02120300000000202051";

const buchung = (tag: string, ref: string, zweck = `Rechnung ${ref}`): FintsTestbankUmsatz => ({ tag, betrag: "10,00", name: "Muster GmbH", zweck, ref });
/** Ohne Kennung der Bank; NOTPROVIDED liest Haben als fehlende Referenz */
const ohne = (tag: string, zweck: string) => buchung(tag, "NOTPROVIDED", zweck);

/**
 * Altbestand aus der Zeit, als Haben einen Buchungstag mit Offset in UTC einen Tag zu früh speicherte. Die Testbank liefert
 * ihn im ersten Abruf mit dem Vortag; danach nennt sie den richtigen Tag.
 */
describe.skipIf(!testDatabaseUrl)("Dublettenverdacht zum Vortag beim Abruf über FinTS (Postgres)", () => {
  let sql: postgres.Sql;
  let testbank: FintsTestbank;
  let bank: typeof import("./index.ts");

  beforeAll(async () => {
    process.env.FINTS_PRODUKT_ID = PRODUKT;
    testbank = await startFintsTestbank({ produktId: PRODUKT, bankname: "Testbank", konten: [{ iban: IBAN, nummer: "0000202051", name: "Girokonto" }] });
    testbank.zustand.camt = true;
  });

  afterAll(() => testbank?.schliessen());

  beforeEach(async () => {
    sql = await setupTestDb();
    // Erst jetzt, setupTestDb setzt die Umgebung der App
    bank = await import("./index.ts");
  });

  afterEach(() => sql?.end());

  const liefert = (heute: string, buchungen: FintsTestbankUmsatz[]) => {
    testbank.zustand.camtXml[IBAN] = [camtBericht(IBAN, { saldo: true, tag: heute, buchungen })];
  };

  async function verbinden(heute: string, buchungen: FintsTestbankUmsatz[]) {
    liefert(heute, buchungen);
    const wahl = await bank.fintsVerbinden(ACTOR, { blz: "12030000", url: testbank.url, benutzer: "max", pin: "12345" }, heute);
    if (wahl.art !== "verfahren") throw new Error("Verfahren erwartet");
    expect(await bank.fintsFortsetzen(ACTOR, wahl.vorgang, { verfahren: 921 })).toMatchObject({ art: "fertig", ok: true, neu: buchungen.length });
  }

  async function abrufen(heute: string, buchungen: FintsTestbankUmsatz[]) {
    liefert(heute, buchungen);
    const [verbindung] = await sql<{ id: string }[]>`select id from fints_connections`;
    const ergebnis = await bank.fintsAbrufen(ACTOR, verbindung!.id, heute);
    if (ergebnis.art !== "fertig" || !ergebnis.ok) throw new Error(JSON.stringify(ergebnis));
    return ergebnis.neu;
  }

  /** Offene Verdachtspaare: welcher Umsatz weichen soll und welcher bleibt, je mit Bankreferenz und Tag */
  async function verdacht() {
    const paare = await sql<{ weicht: string; bleibt: string }[]>`
      select concat_ws(' ', w.bank_reference, w.booking_date) as weicht, concat_ws(' ', b.bank_reference, b.booking_date) as bleibt
        from bank_duplicate_reviews d
        join bank_transactions w on w.id = d.transaction_id join bank_transactions b on b.id = d.original_transaction_id
       where not d.manual order by 1`;
    return paare.map((p) => `${p.weicht} für ${p.bleibt}`);
  }

  const umsatz = async (ref: string, tag: string) =>
    (await sql<{ id: string }[]>`select id from bank_transactions where bank_reference = ${ref} and booking_date = ${tag}`)[0]!.id;

  const offene = async () => (await bank.listAccounts())[0]!.openCount;

  /** Der einzige Verdacht an diesem Umsatz, bestätigt wie mit „Ist eine Dublette“ */
  async function bestaetigen(transactionId: string) {
    const [pruefung] = (await bank.transactionDetail(transactionId))!.duplicateReviews;
    expect(pruefung).toMatchObject({ decision: "pending", sharedFetch: false, confirmationBlockReason: null });
    await bank.decideDuplicate(ACTOR, { id: pruefung!.id, decision: "duplicate", requestId: crypto.randomUUID() });
  }

  /** Gespeichert am Vortag und als Privateinlage zugeordnet, danach ein Abruf mit dem richtigen Tag */
  async function zugeordnetUndNeuGeliefert(vortag: string, tag: string, heute: string, amount = 10_00) {
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform, kleinunternehmer)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist', 'einzelunternehmen', false)`;
    await verbinden(heute, [buchung(vortag, "R1")]);
    const alt = await umsatz("R1", vortag);
    await bank.allocate(ACTOR, { kind: "privat", transactionId: alt, amount });
    expect(await abrufen(heute, [buchung(`${tag}+02:00`, "R1")])).toBe(1);
    return { alt, neu: await umsatz("R1", tag) };
  }

  it("behält bei offenen Umsätzen den richtigen Tag und legt jeden Verdacht nur einmal an", async () => {
    await verbinden("2026-10-21", [buchung("2026-10-04", "R1"), buchung("2026-10-13", "R2"), buchung("2026-10-15", "R3"), buchung("2026-10-19", "R4")]);
    const jetzt = [buchung("2026-10-14+02:00", "R2"), buchung("2026-10-16+02:00", "R3"), buchung("2026-10-20+02:00", "R4"), buchung("2026-10-22+02:00", "R5")];
    expect(await abrufen("2026-10-22", jetzt)).toBe(4);
    const paare = ["R2 2026-10-13 für R2 2026-10-14", "R3 2026-10-15 für R3 2026-10-16", "R4 2026-10-19 für R4 2026-10-20"];
    expect(await verdacht()).toEqual(paare);

    expect(await abrufen("2026-10-23", jetzt)).toBe(0);
    expect(await verdacht()).toEqual(paare);
    await bestaetigen(await umsatz("R4", "2026-10-19"));
    expect(await offene()).toBe(7);
  });

  it.each([
    ["ganz", 10_00, 0],
    ["teilweise", 4_00, 1],
  ])("behält im selben Monat den schon %s zugeordneten Umsatz", async (_, amount, offen) => {
    const { neu } = await zugeordnetUndNeuGeliefert("2026-10-19", "2026-10-20", "2026-10-21", amount);
    expect(await verdacht()).toEqual(["R1 2026-10-20 für R1 2026-10-19"]);
    expect(await offene()).toBe(offen + 1);
    await bestaetigen(neu);
    expect(await offene()).toBe(offen);
  });

  it("behält am Monatswechsel den richtigen Tag, auch wenn der alte Umsatz schon zugeordnet ist", async () => {
    const { alt } = await zugeordnetUndNeuGeliefert("2026-09-30", "2026-10-01", "2026-10-02");
    expect(await verdacht()).toEqual(["R1 2026-09-30 für R1 2026-10-01"]);
    await expect(bestaetigen(alt)).rejects.toThrow();
    const [zuordnung] = (await bank.transactionDetail(alt))!.allocations;
    await bank.reverseAllocation(ACTOR, zuordnung!.id);
    await bestaetigen(alt);
    expect(await offene()).toBe(1);
  });

  it("ordnet gleiche Zahlungen eines Tages nach der Bankreferenz zu", async () => {
    await verbinden("2026-10-21", [buchung("2026-10-19", "R1", "Parken"), buchung("2026-10-19", "R2", "Parken")]);
    expect(await abrufen("2026-10-22", [buchung("2026-10-20", "R2", "Parken"), buchung("2026-10-20", "R1", "Parken")])).toBe(2);
    expect(await verdacht()).toEqual(["R1 2026-10-19 für R1 2026-10-20", "R2 2026-10-19 für R2 2026-10-20"]);
  });

  it("erkennt auch von gleichen Zahlungen an zwei Tagen die doppelt gespeicherte", async () => {
    await verbinden("2026-10-21", [buchung("2026-10-18", "R1", "Parken"), buchung("2026-10-19", "R2", "Parken")]);
    expect(await abrufen("2026-10-22", [buchung("2026-10-19", "R1", "Parken"), buchung("2026-10-20", "R2", "Parken")])).toBe(1);
    expect(await verdacht()).toEqual(["R2 2026-10-19 für R2 2026-10-20"]);
  });

  it("stellt ohne Bankreferenz jedem von zwei gleichen Umsätzen eines Tages einen eigenen gegenüber", async () => {
    await verbinden("2026-10-21", [ohne("2026-10-19", "Parken"), ohne("2026-10-19", "Parken")]);
    expect(await abrufen("2026-10-22", [ohne("2026-10-20", "Parken"), ohne("2026-10-20", "Parken")])).toBe(2);
    const [beteiligt] = await sql<{ weicht: number; bleibt: number }[]>`
      select count(distinct transaction_id)::int as weicht, count(distinct original_transaction_id)::int as bleibt from bank_duplicate_reviews`;
    expect(beteiligt).toEqual({ weicht: 2, bleibt: 2 });
  });

  it.each([
    ["anderem Betrag", { betrag: "11,00" }],
    ["anderer Gegen-IBAN", { iban: "DE44500105175407324931" }],
    ["anderem Verwendungszweck", { zweck: "Laden" }],
  ])("hält einen Umsatz mit %s für eine eigene Zahlung", async (_, anders) => {
    const iban = "DE89370400440532013000";
    await verbinden("2026-10-21", [{ ...ohne("2026-10-19", "Parken"), iban }]);
    expect(await abrufen("2026-10-22", [{ ...ohne("2026-10-20", "Parken"), iban, ...anders }])).toBe(1);
    expect(await verdacht()).toEqual([]);
  });

  it("vergleicht ohne Bankreferenz nur, was die Bank am alten Tag nicht mehr nennt", async () => {
    await verbinden("2026-10-21", [ohne("2026-10-18", "Miete"), ohne("2026-10-21", "Parken")]);
    expect(await abrufen("2026-10-22", [ohne("2026-10-19", "Miete"), ohne("2026-10-21", "Parken"), ohne("2026-10-22", "Parken")])).toBe(2);
    expect(await verdacht()).toEqual(["2026-10-18 für 2026-10-19"]);
  });

  it("lässt gleiche Zahlungen in Ruhe, wenn der Abruf nach dem Vortag beginnt und die Bankreferenz eine andere ist", async () => {
    await verbinden("2026-10-20", [buchung("2026-10-20", "R1", "Parken")]);
    const [verbindung] = await sql<{ id: string }[]>`select id from fints_connections`;
    await bank.removeFintsConnection(ACTOR, verbindung!.id);
    await verbinden("2026-10-21", [buchung("2026-10-21", "R2", "Parken")]);
    expect(await verdacht()).toEqual([]);
  });

  it("vergleicht nur mit Umsätzen desselben Kontos", async () => {
    const andere = await bank.createAccount(ACTOR, { name: "Tagesgeld", iban: "DE89370400440532013000" });
    const [bestand] = await sql<{ id: string }[]>`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${andere.id}, 'Bestand', 'bestand', 'fints', 1, 0) returning id`;
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, currency, purpose, bank_reference, dedup_hash)
      values (${andere.id}, ${bestand!.id}, '2026-10-19', 1000, 'EUR', 'Rechnung R1', 'R1', 'bestand')`;
    await verbinden("2026-10-21", [buchung("2026-10-20", "R1")]);
    expect(await verdacht()).toEqual([]);
  });

  it("vergleicht nicht mit einem Umsatz vom Vortag aus einer Datei", async () => {
    const datei = camtBericht(IBAN, { saldo: true, tag: "2026-10-19", buchungen: [buchung("2026-10-19", "R1")] })
      .replace("camt.052", "camt.053")
      .replaceAll("BkToCstmrAcctRpt", "BkToCstmrStmt")
      .replaceAll("Rpt>", "Stmt>");
    const konto = await bank.createAccount(ACTOR, { name: "Girokonto", iban: IBAN });
    expect(await bank.importStatement(ACTOR, { bytes: new TextEncoder().encode(datei), filename: "auszug.xml" }, konto.id)).toMatchObject({ added: 1 });
    await verbinden("2026-10-21", [buchung("2026-10-20", "R1")]);
    expect(await verdacht()).toEqual([]);
  });
});
