import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, dkbCsv, firma } from "./test-liquiditaet.ts";

/*
 * Vorauszahlungen in der Liquiditätsvorschau (#1381) gegen Postgres: die letzte zugeordnete Zahlung je Steuerart
 * fortgeschrieben, Nachzahlungen für frühere Jahre und aufgehobene Zuordnungen zählen nicht; ohne Zahlung zur Einkommensteuer
 * ein Hinweis statt einer Schätzung (#2739); ein nicht gezahlter Termin nach der letzten Zahlung bleibt überfällig stehen. Einzelunternehmen (ESt privat,
 * SKR03/Ist und SKR04/Soll), GbR (nur GewSt) und GmbH (KSt, GewSt), auch mit Wirtschaftsjahr ab Oktober.
 */

const PERSON = { a: { vorname: "Max", name: "Muster" } };

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Vorauszahlungen (Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let vorauszahlungen: typeof import("./vorauszahlungen.ts");
  let kontext: typeof import("./kontext.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("../bank/index.ts");
    vorauszahlungen = await import("./vorauszahlungen.ts");
    kontext = await import("./kontext.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  type Art = "est" | "soli" | "kist" | "kst" | "gewst";

  /** Zahlungen ans Finanzamt importieren und als Steuer zuordnen: [Datum, Betrag in Cent, Steuerart, Bezugsjahr] */
  async function zahlungen(liste: [datum: string, betrag: number, art: Art, jahr: number][]) {
    const euro = (cent: number) => `-${(cent / 100).toFixed(2).replace(".", ",")}`;
    await bank.importStatement(ACTOR, dkbCsv(liste.map(([datum, betrag, art, jahr]) => [datum, "Finanzamt Regensburg", `${art} ${jahr}`, euro(betrag)])), null);
    for (const [, betrag, art, jahr] of liste) {
      const [tx] = await sql<{ id: string }[]>`select id from bank_transactions t where purpose = ${`${art} ${jahr}`} and amount = ${-betrag}
        and not exists (select 1 from allocations a where a.transaction_id = t.id)`;
      await bank.allocate(ACTOR, { kind: "steuer", transactionId: tx!.id, amount: -betrag, steuer: { art, jahr, posten: "steuer" } });
    }
  }

  const kurz = ({ posten }: Awaited<ReturnType<typeof vorauszahlungen.vorauszahlungPosten>>) =>
    posten.map((p) => [p.datum, p.betrag, p.sicherheit, p.privat ?? false, p.text]);

  it("Einzelunternehmen (SKR03, Ist): letzte Zahlung je Steuerart fortgeschrieben, ESt privat, GewSt nicht", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist", taxpayer: PERSON });
    await zahlungen([
      ["10.06.26", 100_000, "est", 2026],
      ["10.09.26", 120_000, "est", 2026],
      ["10.09.26", 6_600, "soli", 2026],
      ["17.08.26", 50_000, "gewst", 2026],
      // Nachzahlung aus dem Bescheid für 2024: keine Vorauszahlung
      ["01.10.26", 300_000, "est", 2024],
      // Zugeordnet und wieder aufgehoben
      ["05.11.26", 5_000, "kist", 2026],
    ]);
    const [kist] = await sql<{ id: string }[]>`select id from allocations where tax_type = 'kist'`;
    await bank.reverseAllocation(ACTOR, kist!.id, "2026-11-06");

    const ergebnis = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "6m"));
    expect(ergebnis.hinweise).toEqual([]);
    expect(kurz(ergebnis)).toEqual([
      ["2026-12-10", 120_000, "erwartet", true, "Einkommensteuer, wie zuletzt gezahlt"],
      ["2027-03-10", 120_000, "erwartet", true, "Einkommensteuer, wie zuletzt gezahlt"],
      // 15.11.2026 (Sonntag, also 16.11.) liegt vor heute, nach dem ersten Bankumsatz (10.06.) und ist nicht gezahlt: Er
      // bleibt stehen, der Kern rückt ihn auf heute. 15.05.2027 ist ein Samstag, der Montag danach Pfingstmontag
      ["2026-11-16", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2027-02-15", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2027-05-18", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2026-12-10", 6_600, "erwartet", true, "Solidaritätszuschlag, wie zuletzt gezahlt"],
      ["2027-03-10", 6_600, "erwartet", true, "Solidaritätszuschlag, wie zuletzt gezahlt"],
    ]);
    const [est] = await sql<
      { transaction_id: string }[]
    >`select transaction_id from allocations where tax_type = 'est' and tax_year = 2026 order by created_at desc limit 1`;
    expect(ergebnis.posten[0]?.quelle).toEqual({ art: "vorauszahlung", id: est!.transaction_id });
  }, 30_000);

  it("Einzelunternehmen ohne Zahlung zur Einkommensteuer (SKR04, Soll): keine Schätzung, ein Hinweis; ohne festgesetzte Vorauszahlungen keiner", async () => {
    await firma(sql, { kontenrahmen: "SKR04", versteuerung: "soll", taxpayer: PERSON });
    await zahlungen([["17.08.26", 50_000, "gewst", 2026]]);
    const ergebnis = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "6m"));
    expect(ergebnis.posten.every((p) => p.text.startsWith("Gewerbesteuer"))).toBe(true);
    expect(ergebnis.hinweise).toEqual([vorauszahlungen.EST_VORAUSZAHLUNG_UNBEKANNT]);

    await sql`update company set taxpayer = ${JSON.stringify({ ...PERSON, keineVorauszahlungen: true })}::jsonb`;
    expect((await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "6m"))).hinweise).toEqual([]);
  }, 30_000);

  it("Einzelunternehmen (SKR03, Ist): eine Zahlung zum Soli genügt, der Hinweis entfällt", async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist", taxpayer: PERSON });
    await zahlungen([["10.09.26", 6_600, "soli", 2026]]);
    expect((await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "6m"))).hinweise).toEqual([]);
  }, 30_000);

  it("GbR (SKR03, Ist): Gewerbesteuer fortgeschrieben, keine Einkommensteuer (#639)", async () => {
    // Persönliche Angaben (bei der GbR einer Ansprechperson) ändern nichts: Den Gewinn der GbR stellt das Finanzamt fest
    await firma(sql, { rechtsform: "gbr", kontenrahmen: "SKR03", versteuerung: "ist", taxpayer: PERSON });
    await zahlungen([["17.08.26", 50_000, "gewst", 2026]]);
    const posten = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "6m"));
    expect(kurz(posten)).toEqual([
      ["2026-11-16", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2027-02-15", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2027-05-18", 50_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
    ]);
  }, 30_000);

  it("GmbH (SKR04, Soll): Körperschaft- und Gewerbesteuer fortgeschrieben, nicht privat", async () => {
    await firma(sql, { rechtsform: "gmbh", kontenrahmen: "SKR04", versteuerung: "soll" });
    await zahlungen([
      ["10.09.26", 200_000, "kst", 2026],
      ["10.09.26", 11_000, "soli", 2026],
      ["17.08.26", 80_000, "gewst", 2026],
    ]);
    const posten = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "13w"));
    expect(kurz(posten)).toEqual([
      // 15.11.2026 (Sonntag, also 16.11.) ist nach dem ersten Bankumsatz am 17.08. nicht gezahlt: überfällig
      ["2026-11-16", 80_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2027-02-15", 80_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2026-12-10", 200_000, "erwartet", false, "Körperschaftsteuer, wie zuletzt gezahlt"],
      ["2026-12-10", 11_000, "erwartet", false, "Solidaritätszuschlag, wie zuletzt gezahlt"],
    ]);
  }, 30_000);

  it("GmbH (SKR03, Ist) mit Wirtschaftsjahr ab Oktober: die Zahlung im Dezember ist Vorauszahlung des Jahres, das im September endet (#2880)", async () => {
    await firma(sql, { rechtsform: "gmbh", kontenrahmen: "SKR03", versteuerung: "ist" });
    await sql`update company set wirtschaftsjahr_beginn = 10 where id = 1`;
    // § 31 Abs. 2 KStG, § 19 Abs. 2 GewStG: Vorauszahlungen für 2026 laufen im Wirtschaftsjahr 01.10.2025 bis 30.09.2026
    await zahlungen([
      ["10.12.25", 200_000, "kst", 2026],
      ["15.11.25", 80_000, "gewst", 2026],
    ]);
    const posten = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-01-20", "13w"));
    expect(kurz(posten)).toEqual([
      ["2026-02-16", 80_000, "erwartet", false, "Gewerbesteuer, wie zuletzt gezahlt"],
      ["2026-03-10", 200_000, "erwartet", false, "Körperschaftsteuer, wie zuletzt gezahlt"],
    ]);
  }, 30_000);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "GmbH (%s, %s): nicht gezahlte Körperschaftsteuer im September bleibt überfällig stehen, bis sie gezahlt ist",
    async (kontenrahmen, versteuerung) => {
      await firma(sql, { rechtsform: "gmbh", kontenrahmen, versteuerung });
      await zahlungen([["10.06.26", 200_000, "kst", 2026]]);
      const vorher = await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "4w"));
      expect(kurz(vorher)).toEqual([
        ["2026-09-10", 200_000, "erwartet", false, "Körperschaftsteuer, wie zuletzt gezahlt"],
        ["2026-12-10", 200_000, "erwartet", false, "Körperschaftsteuer, wie zuletzt gezahlt"],
      ]);
      // Die Zahlung im September kam: nichts mehr überfällig
      await zahlungen([["10.09.26", 200_000, "kst", 2026]]);
      expect(kurz(await vorauszahlungen.vorauszahlungPosten(await kontext.ladeKontext("2026-11-20", "4w")))).toEqual([
        ["2026-12-10", 200_000, "erwartet", false, "Körperschaftsteuer, wie zuletzt gezahlt"],
      ]);
    },
    30_000,
  );
});
