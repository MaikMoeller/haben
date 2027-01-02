import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, firma } from "./test-liquiditaet.ts";

/*
 * Rückblick auf eine Momentaufnahme (#2539) gegen Postgres: tatsächlicher Stand aus dem heutigen minus die späteren Umsätze,
 * dieselben Konten wie in der Aufnahme, Gründe aus den Zuordnungen im Bankabgleich. Kontenrahmen und Versteuerung ändern
 * daran nichts, die Vorschau dahinter prüfen deren Tests.
 */

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Rückblick (Postgres)", () => {
  const IBANS: Record<string, string> = { Giro: "DE02100100100006820101", Tagesgeld: "DE89370400440532013000", Zweitkonto: "DE02120300000000202051" };
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let liquiditaet: typeof import("./index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    liquiditaet = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await leeren(sql)`truncate liquidity_snapshots`;
  });

  // Laufende Nummer für eindeutige Prüfsummen
  let nr = 0;
  const pruefsumme = () => String(++nr).padStart(64, "0");

  async function auszug(kontoId: string, von: string | null, bis: string, anfang: number | null, ende: number | null) {
    const [row] = await sql<{ id: string }[]>`
      insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, opening_balance, closing_balance, added, skipped)
      values (${kontoId}, 'auszug.xml', ${pruefsumme()}, 'camt', ${von}, ${bis}, ${anfang}, ${ende}, 1, 0) returning id`;
    return row!.id;
  }

  async function konto(name: string, purpose: string, saldo: number) {
    const [row] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, iban) values (${name}, ${purpose}, ${IBANS[name]!}) returning id`;
    return { id: row!.id, import: await auszug(row!.id, "2026-11-01", "2026-11-15", null, saldo) };
  }

  async function umsatz(k: { id: string; import: string }, datum: string, betrag: number, zweck = "Umsatz") {
    const [row] = await sql<{ id: string }[]>`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, purpose, dedup_hash)
      values (${k.id}, ${k.import}, ${datum}, ${betrag}, ${zweck}, ${pruefsumme()}) returning id`;
    return row!.id;
  }

  /** Miete 5.000 € ohne Steuer per Bank je Monat ab 01.12.2026 */
  const miete = () => sql`insert into recurring_documents (name, status, supplier_name, payment, amounts, tax_shown, kleinbetrag,
      recurrence, anchor_day, start_date, next_date, due_days, sha256, filename, mime_type, size)
    values ('Miete', 'aktiv', 'Vermieter Muster', 'bank', ${JSON.stringify([{ taxRate: 0, net: 500_000, tax: 0, category: "miete" }])}::jsonb,
            false, false, 'P1M', 1, '2026-01-01', '2026-12-01', 0, ${"b".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)`;

  it("ohne Aufnahme leer, und Ansehen schreibt nichts", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    const vorher = await sql`select count(*)::int as n from audit_log`;
    expect(await liquiditaet.liquiditaetsRueckblick("2026-11-20", { raster: "woche" })).toEqual({ aufnahmen: [], rueckblick: null, hinweise: [], konten: [] });
    expect(await sql`select count(*)::int as n from liquidity_snapshots`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from audit_log`).toEqual(vorher);
  });

  it("vergleicht die Konten der Aufnahme mit dem tatsächlichen Verlauf und nennt die Gründe", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const tagesgeld = await konto("Tagesgeld", "ruecklage", 700_000);
    await miete();
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    // Nach der Aufnahme eröffnet: zählt nicht mit, auch wenn es heute zum Bestand gehört
    const neu = await konto("Zweitkonto", "geschaeft", 50_000);

    // Endsaldo am 07.12.: 10.000 € + 1.200 € − 5.100 € − 300 € − 2.000 €
    giro.import = await auszug(giro.id, "2026-11-16", "2026-12-07", 1_000_000, 380_000);
    await umsatz(giro, "2026-11-18", 120_000, "offen");
    const privat = await umsatz(giro, "2026-12-01", -510_000, "privat");
    await bank.allocate(ACTOR, { kind: "privat", transactionId: privat, amount: -510_000 });
    const steuer = await umsatz(giro, "2026-12-03", -30_000, "steuer");
    await bank.allocate(ACTOR, { kind: "steuer", transactionId: steuer, amount: -30_000, steuer: { art: "gewst", jahr: 2026, posten: "steuer" } });
    await umsatz(giro, "2026-12-07", -200_000, "nach der letzten ganzen Woche");
    await umsatz(tagesgeld, "2026-11-20", 99_999);
    await umsatz(neu, "2026-11-20", 88_888);

    const { aufnahmen, rueckblick, hinweise } = await liquiditaet.liquiditaetsRueckblick("2026-12-10", { raster: "woche" });
    expect(aufnahmen).toEqual(["2026-11-16"]);
    expect(rueckblick).toMatchObject({
      datum: "2026-11-16",
      bis: "2027-02-14",
      bekanntBis: "2026-12-07",
      start: { erwartet: 1_000_000, tatsaechlich: 1_000_000 },
    });
    expect(rueckblick!.zeitraeume.slice(0, 5).map((z) => [z.stichtag, z.erwartet, z.tatsaechlich])).toEqual([
      ["2026-11-22", 1_000_000, 1_120_000],
      ["2026-11-29", 1_000_000, 1_120_000],
      ["2026-12-06", 500_000, 580_000],
      ["2026-12-07", 500_000, 380_000],
      ["2026-12-20", 500_000, null],
    ]);
    expect(rueckblick!.gruende).toEqual({
      bis: "2026-12-06",
      start: 0,
      zeilen: [
        { gruppe: "andere", erwartet: 0, tatsaechlich: -510_000, abweichung: -510_000 },
        { gruppe: "belege", erwartet: -500_000, tatsaechlich: 0, abweichung: 500_000 },
        { gruppe: "offen", erwartet: 0, tatsaechlich: 120_000, abweichung: 120_000 },
        { gruppe: "steuern", erwartet: 0, tatsaechlich: -30_000, abweichung: -30_000 },
      ],
      abweichung: 80_000,
    });
    expect(hinweise).toEqual(["Der Vergleich reicht bis 07.12.2026, so weit gehen die Umsätze von Giro."]);
    expect((await liquiditaet.liquiditaetsRueckblick("2026-12-10", { raster: "monat" })).rueckblick!.zeitraeume[0]).toMatchObject({
      von: "2026-11-16",
      bis: "2026-11-30",
      tatsaechlich: 1_120_000,
    });
  });

  it("aufgehobene Zuordnungen zählen wieder als offen, verrechnete Umsätze als nicht in der Vorschau", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 990_000);
    const id = await umsatz(giro, "2026-11-18", -10_000);
    await bank.allocate(ACTOR, { kind: "privat", transactionId: id, amount: -10_000 });
    const [zuordnung] = await sql<{ id: string }[]>`select id from allocations`;
    await bank.reverseAllocation(ACTOR, zuordnung!.id, "2026-11-19");
    // Fehlbuchung über das Ende der ersten Woche hinweg
    const hin = await umsatz(giro, "2026-11-19", 70_000);
    const zurueck = await umsatz(giro, "2026-11-24", -70_000);
    await bank.neutralizeTransactions(ACTOR, { transactionId: hin, counterTransactionId: zurueck, note: "Fehlbuchung der Bank" });

    const erste = await liquiditaet.liquiditaetsRueckblick("2026-11-23", { raster: "woche" });
    expect(erste.rueckblick!.gruende?.zeilen).toEqual([
      { gruppe: "andere", erwartet: 0, tatsaechlich: 70_000, abweichung: 70_000 },
      { gruppe: "offen", erwartet: 0, tatsaechlich: -10_000, abweichung: -10_000 },
    ]);
    const zweite = await liquiditaet.liquiditaetsRueckblick("2026-12-10", { raster: "woche" });
    expect(zweite.rueckblick!.gruende?.zeilen).toEqual([{ gruppe: "offen", erwartet: 0, tatsaechlich: -10_000, abweichung: -10_000 }]);
  });

  it("rechnet später importierte Umsätze von davor zum Startstand, am Tag der Aufnahme schon bekannte nicht doppelt", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    // Montag früh importiert, die Aufnahme kennt den Umsatz schon
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-16", 1_000_000, 1_040_000);
    await umsatz(giro, "2026-11-16", 40_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    // Erst danach kommt eine Zahlung vom Freitag davor und eine vom selben Tag
    giro.import = await auszug(giro.id, "2026-11-13", "2026-11-23", null, 1_035_000);
    await umsatz(giro, "2026-11-13", -25_000);
    await umsatz(giro, "2026-11-16", 20_000);

    const { rueckblick } = await liquiditaet.liquiditaetsRueckblick("2026-11-24", { raster: "woche" });
    expect(rueckblick!.start).toEqual({ erwartet: 1_040_000, tatsaechlich: 1_015_000 });
    expect(rueckblick!.zeitraeume[0]).toMatchObject({ tatsaechlich: 1_035_000, abweichung: -5_000 });
    expect(rueckblick!.gruende).toMatchObject({ start: -25_000, abweichung: -5_000, zeilen: [{ gruppe: "offen", tatsaechlich: 20_000 }] });
  });

  it("wählt ohne Angabe die jüngste Aufnahme, die mindestens vier Wochen alt ist, sonst die älteste", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    for (const tag of ["2026-11-16", "2026-11-23", "2026-11-30"]) await liquiditaet.runDueMomentaufnahme(tag);
    const gewaehlt = async (heute: string, aufnahme?: string) =>
      (await liquiditaet.liquiditaetsRueckblick(heute, { raster: "woche", aufnahme })).rueckblick!.datum;
    expect(await gewaehlt("2026-12-02")).toBe("2026-11-16");
    expect(await gewaehlt("2026-12-22")).toBe("2026-11-23");
    expect(await gewaehlt("2026-12-22", "2026-11-30")).toBe("2026-11-30");
    // Schon gelöscht oder nie dagewesen: die Vorauswahl, die Seite nennt es
    expect(await gewaehlt("2026-12-22", "2025-01-06")).toBe("2026-11-23");
    expect((await liquiditaet.liquiditaetsRueckblick("2026-12-22", { raster: "woche" })).aufnahmen).toEqual(["2026-11-30", "2026-11-23", "2026-11-16"]);
  });

  it("nennt bei einer Aufnahme von heute, wann der Vergleich beginnt", async () => {
    await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    const { rueckblick, hinweise } = await liquiditaet.liquiditaetsRueckblick("2026-11-16", { raster: "woche" });
    expect(rueckblick!.bekanntBis).toBeNull();
    expect(hinweise).toEqual(["Die Aufnahme ist von heute. Der Vergleich beginnt morgen, wenn der erste Tag vorbei ist."]);
  });

  it("zeigt ohne neue Umsätze und mit einem ausgeschlossenen Konto nur die Vorhersage und nennt den Grund", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const zweit = await konto("Zweitkonto", "geschaeft", 200_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    const stand = async () => {
      const { rueckblick, hinweise } = await liquiditaet.liquiditaetsRueckblick("2026-12-10", { raster: "woche" });
      expect(rueckblick!.bekanntBis).toBeNull();
      return hinweise;
    };
    expect(await stand()).toEqual(["Seit der Aufnahme hat Haben noch keine Umsätze von Zweitkonto; danach steht hier der Vergleich."]);
    await sql`update bank_accounts set excluded_at = now() where id = ${zweit.id}`;
    expect(await stand()).toEqual([
      "Ein Konto der Aufnahme ist inzwischen ausgeschlossen. Ohne seinen Stand lässt sich diese Aufnahme nicht vergleichen; nimm es unter Bank wieder auf.",
    ]);
  });

  it("ein seitdem stillgelegtes Konto zählt mit seinem letzten Stand weiter", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const zweit = await konto("Zweitkonto", "geschaeft", 200_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    zweit.import = await auszug(zweit.id, "2026-11-16", "2026-11-20", 200_000, 0);
    await umsatz(zweit, "2026-11-20", -200_000);
    await sql`update bank_accounts set closed_on = '2026-11-20' where id = ${zweit.id}`;
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_200_000);
    await umsatz(giro, "2026-11-20", 200_000);
    const { rueckblick } = await liquiditaet.liquiditaetsRueckblick("2026-12-01", { raster: "woche" });
    expect(rueckblick!.bekanntBis).toBe("2026-11-30");
    expect(rueckblick!.zeitraeume[1]).toMatchObject({ tatsaechlich: 1_200_000, abweichung: 0 });
  });

  it("Zahlungsdienstleister: Anfangsbestand plus Umsätze bis zu dem Tag", async () => {
    const [paypal] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, ledger_index)
      values ('PayPal', 'zahlungsdienstleister', 'paypal', 1) returning id`;
    await sql`insert into bank_opening_balances (bank_account_id, cutoff, amount, kind, source, decided_by)
      values (${paypal!.id}, '2026-10-31', 30_000, 'set', 'eingabe', 'test')`;
    await konto("Giro", "geschaeft", 1_000_000);
    const pp = { id: paypal!.id, import: await auszug(paypal!.id, "2026-11-01", "2026-11-15", null, null) };
    await umsatz(pp, "2026-11-10", 5_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    const [giro] = await sql<{ id: string }[]>`select id from bank_accounts where name = 'Giro'`;
    await auszug(giro!.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    pp.import = await auszug(pp.id, "2026-11-16", "2026-11-30", null, null);
    await umsatz(pp, "2026-11-18", 7_000);
    await umsatz(pp, "2026-11-25", 9_000);
    const { rueckblick } = await liquiditaet.liquiditaetsRueckblick("2026-12-01", { raster: "woche" });
    expect(rueckblick!.start).toEqual({ erwartet: 1_035_000, tatsaechlich: 1_035_000 });
    expect(rueckblick!.zeitraeume.slice(0, 2).map((z) => z.tatsaechlich)).toEqual([1_042_000, 1_051_000]);
  });

  it("nennt eine Lücke zwischen den Kontoauszügen im verglichenen Zeitraum", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, "2026-11-16", "2026-11-20", 1_000_000, 1_000_000);
    const [vor] = (await liquiditaet.liquiditaetsRueckblick("2026-11-21", { raster: "woche" })).hinweise;
    expect(vor).toBeUndefined();
    // Der 21. bis 23. fehlt: 100 € weniger als am Ende des Auszugs davor
    await auszug(giro.id, "2026-11-24", "2026-11-30", 990_000, 990_000);
    const { hinweise } = await liquiditaet.liquiditaetsRueckblick("2026-12-01", { raster: "woche" });
    expect(hinweise).toEqual([
      "Die Kontoauszüge von Giro schließen vor dem 24.11.2026 nicht aneinander an, vermutlich fehlen Umsätze. Der tatsächliche Stand davor kann falsch sein.",
    ]);
  });

  const blick = (heute: string) => liquiditaet.liquiditaetsRueckblick(heute, { raster: "woche" });

  it("nennt eine Lücke in den Auszügen auch nach dem Ende der Aufnahme: Von dort wird zurückgerechnet", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, "2026-11-16", "2027-02-20", 1_000_000, 1_000_000);
    // 21. bis 28.02. fehlt: 1.000 € Ausgaben
    await auszug(giro.id, "2027-03-01", "2027-03-31", 900_000, 900_000);
    const { hinweise } = await blick("2027-04-01");
    expect(hinweise).toEqual([expect.stringContaining("Giro schließen vor dem 01.03.2027 nicht aneinander an")]);
  });

  it("nennt eine Lücke vor einem leeren Auszug, der nur ein Enddatum hat", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, null, "2026-12-09", 600_000, 600_000);
    const { hinweise, rueckblick } = await blick("2026-12-10");
    expect(rueckblick!.start.tatsaechlich).toBe(600_000);
    expect(hinweise).toEqual([expect.stringContaining("Giro schließen vor dem 09.12.2026 nicht aneinander an")]);
  });

  it("vergleicht einen Auszug, der am Tag eines leeren beginnt, mit dem Auszug davor", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, "2026-11-16", "2026-12-08", 1_000_000, 1_000_000);
    await auszug(giro.id, null, "2026-12-09", 600_000, 600_000);
    giro.import = await auszug(giro.id, "2026-12-09", "2026-12-12", 1_000_000, 600_000);
    await umsatz(giro, "2026-12-09", -400_000);
    expect(await blick("2026-12-13")).toMatchObject({ rueckblick: { start: { tatsaechlich: 1_000_000 } }, hinweise: [] });
  });

  it("nennt keine Lücke von vor der Aufnahme: Bis dorthin rechnet der Rückblick nicht zurück", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await auszug(giro.id, "2026-11-16", "2026-11-22", 900_000, 900_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-23");
    await auszug(giro.id, "2026-11-23", "2026-11-30", 900_000, 900_000);
    expect(await blick("2026-12-01")).toMatchObject({ rueckblick: { bekanntBis: "2026-11-30" }, hinweise: [] });
  });

  it("zieht Umsätze nach dem Ende des letzten Auszugs nicht vom Endsaldo ab: Sie stecken nicht darin", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    await umsatz(giro, "2026-12-02", -70_000, "vorgemerkt");
    expect((await blick("2026-12-05")).rueckblick!.start.tatsaechlich).toBe(1_000_000);
  });

  it("nennt eine Lücke auch, wenn ein zweites Konto den Vergleich davor beendet", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const zweit = await konto("Zweitkonto", "geschaeft", 200_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(zweit.id, "2026-11-16", "2026-11-25", 200_000, 200_000);
    await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    await auszug(giro.id, "2026-12-05", "2026-12-10", 900_000, 900_000);
    const { hinweise } = await blick("2026-12-11");
    expect(hinweise).toContainEqual(expect.stringContaining("Giro schließen vor dem 05.12.2026 nicht aneinander an"));
  });

  it.each([
    [30_000, [expect.stringContaining("Von PayPal hat Haben noch keine Umsätze.")]],
    [0, []],
  ])("ein Konto mit Anfangsbestand %i, aber ohne Import, begrenzt den Vergleich nicht; mit Geld nennt es der Hinweis", async (anfang, erwartet) => {
    const [paypal] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, ledger_index)
      values ('PayPal', 'zahlungsdienstleister', 'paypal', 1) returning id`;
    await sql`insert into bank_opening_balances (bank_account_id, cutoff, amount, kind, source, decided_by)
      values (${paypal!.id}, '2026-10-31', ${anfang}, 'set', 'eingabe', 'test')`;
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    const { rueckblick, hinweise } = await blick("2026-12-01");
    expect(rueckblick!.bekanntBis).toBe("2026-11-30");
    expect(hinweise).toEqual(erwartet);
  });

  it("nennt ein stillgelegtes Konto, das noch einen Kontostand hat", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const zweit = await konto("Zweitkonto", "geschaeft", 200_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    // Zweitkonto: Umsaetze nur bis 15.11.; am 20.11. Rest auf Giro ueberwiesen und aufgeloest
    await sql`update bank_accounts set closed_on = '2026-11-20' where id = ${zweit.id}`;
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_200_000);
    await umsatz(giro, "2026-11-20", 200_000);
    const { hinweise } = await blick("2026-12-01");
    expect(hinweise).toEqual([expect.stringContaining("Zweitkonto ist stillgelegt")]);
  });

  it("ein seitdem privates Konto hat keine Umsätze „noch nicht zugeordnet“", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const zweit = await konto("Zweitkonto", "geschaeft", 200_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await bank.updateAccount(ACTOR, { id: zweit.id, name: "Zweitkonto", purpose: "privat" });
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    zweit.import = await auszug(zweit.id, "2026-11-16", "2026-11-30", 200_000, 150_000);
    await umsatz(zweit, "2026-11-18", -50_000, "Privateinkauf");
    const { rueckblick } = await blick("2026-12-01");
    expect(rueckblick!.gruende!.zeilen.map((z) => z.gruppe)).toEqual(["andere"]);
  });

  it("zählt eine bestätigte Dublette nicht", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 990_000);
    const original = await umsatz(giro, "2026-11-18", -10_000);
    giro.import = await auszug(giro.id, "2026-11-17", "2026-11-30", null, 990_000);
    const kopie = await umsatz(giro, "2026-11-18", -10_000);
    const [review] = await sql<
      { id: string }[]
    >`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${kopie}, ${original}) returning id`;
    await sql`insert into bank_duplicate_decisions (review_id, decision) values (${review!.id}, 'duplicate')`;
    const { rueckblick } = await blick("2026-12-01");
    expect(rueckblick!.start.tatsaechlich).toBe(1_000_000);
    expect(rueckblick!.gruende!.abweichung).toBe(-10_000);
  });

  it("rechnet ohne neuen Kontostand der Bank vom letzten bekannten zurück, ohne offenen Dublettenverdacht (#4343)", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-20", null, null);
    const original = await umsatz(giro, "2026-11-18", -70_000);
    giro.import = await auszug(giro.id, "2026-11-18", "2026-11-30", null, null);
    const kopie = await umsatz(giro, "2026-11-18", -70_000);
    await sql`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${kopie}, ${original})`;
    const { rueckblick } = await blick("2026-12-01");
    expect(rueckblick!.start.tatsaechlich).toBe(1_000_000);
    expect(rueckblick!.gruende!.abweichung).toBe(-70_000);
  });

  it.each([
    ["Giro", "geschaeft", null, null, IBANS.Giro!],
    ["PayPal", "zahlungsdienstleister", "paypal", 1, null],
  ])(
    "zählt bei Anfangsbestand plus Umsätzen einen offenen Dublettenverdacht wie der heutige Stand mit (%s, #4343)",
    async (name, zweck, anbieter, index, iban) => {
      const [zeile] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, ledger_index, iban)
      values (${name}, ${zweck}, ${anbieter}, ${index}, ${iban}) returning id`;
      const id = zeile!.id;
      await sql`insert into bank_opening_balances (bank_account_id, cutoff, amount, kind, source, decided_by) values (${id}, '2026-10-31', 1000000, 'set', 'eingabe', 'test')`;
      await auszug(id, "2026-11-01", "2026-11-15", null, null);
      await liquiditaet.runDueMomentaufnahme("2026-11-16");
      const original = await umsatz({ id, import: await auszug(id, "2026-11-16", "2026-11-20", null, null) }, "2026-11-18", -70_000);
      const kopie = await umsatz({ id, import: await auszug(id, "2026-11-18", "2026-11-30", null, null) }, "2026-11-18", -70_000);
      await sql`insert into bank_duplicate_reviews (transaction_id, original_transaction_id) values (${kopie}, ${original})`;
      expect((await blick("2026-12-01")).rueckblick!.start.tatsaechlich).toBe(1_000_000);
    },
  );

  it("rechnet nach einer Lücke nur bis zum letzten Kontostand der Bank, mit einem später gebrachten Umsatz davor (#4343)", async () => {
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    giro.import = await auszug(giro.id, "2026-11-16", "2026-11-24", 1_000_000, 900_000);
    await umsatz(giro, "2026-11-18", -100_000);
    giro.import = await auszug(giro.id, "2026-11-24", "2026-11-25", null, null);
    await umsatz(giro, "2026-11-24", -30_000, "am Nachmittag gebucht");
    // 26.11. bis 30.11. fehlt
    giro.import = await auszug(giro.id, "2026-12-01", "2026-12-07", null, null);
    await umsatz(giro, "2026-12-03", -50_000);
    const { rueckblick } = await blick("2026-12-10");
    expect(rueckblick).toMatchObject({ bekanntBis: "2026-11-24", start: { tatsaechlich: 1_000_000 } });
  });

  it("hält die Summe der Umsätze eines stillgelegten Dienstleisters nicht für einen Restbetrag", async () => {
    const [paypal] = await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, ledger_index)
      values ('PayPal', 'zahlungsdienstleister', 'paypal', 1) returning id`;
    const giro = await konto("Giro", "geschaeft", 1_000_000);
    const id = paypal!.id;
    await umsatz({ id, import: await auszug(id, "2026-11-01", "2026-11-15", null, null) }, "2026-11-10", -5_000);
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    await sql`update bank_accounts set closed_on = '2026-11-15' where id = ${id}`;
    await auszug(giro.id, "2026-11-16", "2026-11-30", 1_000_000, 1_000_000);
    expect(await blick("2026-12-01")).toMatchObject({ rueckblick: { gruende: { abweichung: 0 } }, hinweise: [] });
  });
});
