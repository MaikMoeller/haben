import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

type Kontenrahmen = "SKR03" | "SKR04";

const KONTEN = {
  SKR03: { bank: "1200", erloese: "8400", kleinunternehmer: "8195", umsatzsteuer: "1776", saldenvortrag: "9000" },
  SKR04: { bank: "1800", erloese: "4400", kleinunternehmer: "4185", umsatzsteuer: "3806", saldenvortrag: "9000" },
} as const;

/**
 * Vorschlag für den Voranmeldungszeitraum nach § 18 Abs. 2 UStG: Beginn der Tätigkeit ist das Gründungsdatum, sonst die
 * erste Buchung, außer die Bücher beginnen mit einer Eröffnung (#3892). Alle Beträge sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Vorschlag für den Voranmeldungszeitraum (Postgres)", () => {
  let zeitraum: typeof import("./zeitraum.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    zeitraum = await import("./zeitraum.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    withActor = (await import("../../db/actor.ts")).withActor;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: Kontenrahmen, versteuerung: "ist" | "soll", rechtsform: "gmbh" | "einzelunternehmen" = "einzelunternehmen") {
    await leeren(sql)`truncate vat_frequencies, vat_return_submissions, vat_returns, annual_submissions, accounting_transitions, year_closings,
      journal_lines, journal_entries, kleinunternehmer_changes, company cascade`;
    await sql`insert into company (id, name, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'BY', ${versteuerung}, ${kontenrahmen}, ${rechtsform})`;
  }

  /** Barverkauf auf die Bank mit 19 % Umsatzsteuer: Ist und Soll melden ihn im selben Monat */
  async function erloes(kontenrahmen: Kontenrahmen, date: string, netto: number) {
    const k = KONTEN[kontenrahmen];
    const steuer = (netto * 19) / 100;
    await withActor(actor, async (tx) =>
      buchhaltung.post(tx, await buchhaltung.openBooks(tx), {
        date,
        description: "Erlös",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: k.bank, debit: netto + steuer, credit: 0, taxCode: null },
          { account: k.erloese, debit: 0, credit: netto, taxCode: "USt19" },
          { account: k.umsatzsteuer, debit: 0, credit: steuer, taxCode: "USt19" },
        ],
      }),
    );
  }

  /** Steuerfreier Erlös als Kleinunternehmer auf die Bank */
  async function erloesKleinunternehmer(kontenrahmen: Kontenrahmen, date: string) {
    const k = KONTEN[kontenrahmen];
    const lines = [
      { account: k.bank, debit: 100_000, credit: 0, taxCode: null },
      { account: k.kleinunternehmer, debit: 0, credit: 100_000, taxCode: null },
    ];
    await withActor(actor, async (tx) =>
      buchhaltung.post(tx, await buchhaltung.openBooks(tx), { date, description: "Erlös", sourceType: "manuell", sourceId: crypto.randomUUID(), lines }),
    );
  }

  /**
   * Kleinunternehmer ab September 2026, bei `ende` bis zu diesem Tag. Über die Firmendaten nähme der Verlauf nur Tage bis heute
   * an, und der Test hinge an der Uhr; deshalb ohne Trigger.
   */
  async function kleinunternehmerBis(ende: string | null) {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update company set kleinunternehmer = ${ende === null}`;
      await tx`insert into kleinunternehmer_changes (id, effective_date, kleinunternehmer, explicit_date, source)
        values (1, '2026-09-01', true, false, 'setting')`;
      if (ende)
        await tx`insert into kleinunternehmer_changes (id, effective_date, kleinunternehmer, explicit_date, source)
          values (2, ${ende}, false, true, 'setting')`;
    });
  }

  /** Eröffnungsbuchung einer GmbH von Hand, wie unter „Buchung erfassen“ */
  function eroeffnen(kontenrahmen: Kontenrahmen, date: string) {
    const { bank, saldenvortrag } = KONTEN[kontenrahmen];
    const lines = [
      { account: bank, debit: 2_500_000, credit: 0 },
      { account: saldenvortrag, debit: 0, credit: 2_500_000 },
    ];
    return buchhaltung.createManualEntry(actor, { date, description: "Eröffnung", kind: "eroeffnung", lines }, date);
  }

  /** Wechsel von der EÜR zur Bilanz zum 1. Januar, wie unter „Bilanzbeginn vorbereiten“ */
  async function wechselZurBilanz(kontenrahmen: Kontenrahmen, year: number) {
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const heute = `${year}-03-01`;
    await sql`insert into annual_submissions (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml)
      values ('euer', ${year - 1}, 'vermerk', true, 0, 'Musterdaten', '{}', '', '', '')`;
    const { stand } = await bilanzEntwurf({ year, kind: "wechsel" }, heute);
    const balances = [{ account: KONTEN[kontenrahmen].bank, saldo: 119_000 }];
    await bilanzFestschreiben(actor, { year, kind: "wechsel", stand, balances, corrections: [], bestaetigt: true }, heute);
  }

  const vorschlag = async (year: number, foundedOn: string | null = null) => (await zeitraum.frequencyOverview(year, foundedOn)).suggestion;

  it("Wechsel zur Bilanz im Jahr nach der Gründung: monatlich wie ohne den Wechsel (Satz 4; SKR03, Ist)", async () => {
    await firma("SKR03", "ist");
    await erloes("SKR03", "2026-09-10", 100_000);
    const ohneWechsel = await vorschlag(2027);
    await wechselZurBilanz("SKR03", 2027);
    expect(ohneWechsel).toMatchObject({ frequency: "monatlich", reason: expect.stringContaining("Tätigkeit 2026 aufgenommen") });
    expect(await vorschlag(2027)).toEqual(ohneWechsel);
  }, 30_000);

  // 20.000 € netto ab September 2025: 3.800 € Steuer in vier Monaten, 11.400 € im Jahr, mehr als 9.000 €
  it("Wechsel zur Bilanz bis 2026: Steuer des Vorjahres hochgerechnet wie ohne den Wechsel (Satz 6; SKR04, Soll)", async () => {
    await firma("SKR04", "soll");
    await erloes("SKR04", "2025-09-10", 2_000_000);
    const ohneWechsel = await vorschlag(2026);
    await wechselZurBilanz("SKR04", 2026);
    expect(ohneWechsel).toEqual({
      frequency: "monatlich",
      reason: "Steuer 2025 auf ein Jahr hochgerechnet (4 Monate): 11.400 €, mehr als 9.000 €: monatlich (§ 18 Abs. 2 Satz 2 UStG).",
      unvollstaendig: null,
    });
    expect(await vorschlag(2026)).toEqual(ohneWechsel);
  }, 30_000);

  it.each([
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const)(
    "stornierte Eröffnung: gezählt ab der ersten übrigen Buchung, auch für die Fristen (GmbH, %s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(kontenrahmen, versteuerung, "gmbh");
      await buchhaltung.reverseManualEntry(actor, await eroeffnen(kontenrahmen, "2026-01-01"), undefined, "2026-01-05");
      expect(await zeitraum.ersterBuchungsmonat("2026-02-03")).toBe("2026-02");
      await erloes(kontenrahmen, "2026-09-10", 100_000);
      expect(await vorschlag(2027)).toMatchObject({ frequency: "monatlich", reason: expect.stringContaining("Tätigkeit 2026 aufgenommen") });
      expect(await zeitraum.ersterBuchungsmonat("2026-10-05")).toBe("2026-09");
    },
    30_000,
  );

  it("Bücher beginnen mit einer Eröffnung, ohne Gründungsdatum: kein Gründungsfall, das ganze Vorjahr zählt (GmbH, SKR04, Soll)", async () => {
    await firma("SKR04", "soll", "gmbh");
    await eroeffnen("SKR04", "2026-01-01");
    await erloes("SKR04", "2026-09-10", 2_000_000);
    expect(await vorschlag(2027)).toEqual({
      frequency: "vierteljaehrlich",
      reason: "Steuer 2026: 3.800 €, zwischen 2.000 € und 9.000 €: vierteljährlich (§ 18 Abs. 2 Satz 1 UStG).",
      unvollstaendig: null,
    });
    expect(await zeitraum.ersterBuchungsmonat("2026-10-05")).toBe("2026-01");
  }, 30_000);

  it("Gründungsdatum 2019, in Haben ab Juli 2026 ohne Eröffnung: es zählt die Steuer 2026, als unvollständig gekennzeichnet (SKR04, Ist)", async () => {
    await firma("SKR04", "ist");
    await erloes("SKR04", "2026-07-10", 2_000_000);
    const ergebnis = await vorschlag(2027, "2019-04-01");
    expect(ergebnis?.frequency).toBe("vierteljaehrlich");
    expect(ergebnis?.reason).toContain("Steuer 2026: 3.800 €");
    expect(ergebnis?.unvollstaendig).toContain("Unvollständig: In Haben stehen Buchungen erst ab Juli 2026.");
  }, 30_000);

  it("Gründungsdatum März 2026, in Haben ab 1. Januar 2027 mit Eröffnung: monatlich (Satz 4; GmbH, SKR03, Soll)", async () => {
    await firma("SKR03", "soll", "gmbh");
    await eroeffnen("SKR03", "2027-01-01");
    expect(await vorschlag(2027)).toBeNull();
    expect(await vorschlag(2027, "2026-03-01")).toMatchObject({ frequency: "monatlich", reason: expect.stringContaining("Tätigkeit 2026 aufgenommen") });
  }, 30_000);

  it("ein Jahr vor dem Gründungsdatum: kein Vorschlag, der Stand nennt das Jahr des Beginns (SKR03, Ist)", async () => {
    await firma("SKR03", "ist");
    await erloes("SKR03", "2026-12-10", 100_000);
    expect(await zeitraum.frequencyOverview(2026, "2027-02-01")).toMatchObject({ suggestion: null, taetigkeitAb: 2027 });
  }, 30_000);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)(
    "Kleinunternehmer laut Firmendaten, Gründung 2026: 2027 vierteljährlich statt monatlich, 2026 kein Vorschlag (#4038; %s, %s)",
    async (kontenrahmen, versteuerung) => {
      await firma(kontenrahmen, versteuerung);
      await kleinunternehmerBis(null);
      await erloesKleinunternehmer(kontenrahmen, "2026-09-10");
      expect(await zeitraum.frequencyOverview(2027, null)).toMatchObject({
        kleinunternehmer: true,
        previousYearTax: 0,
        suggestion: { frequency: "vierteljaehrlich", reason: expect.stringContaining("Abschn. 18.7 Abs. 1 Satz 4 UStAE") },
      });
      expect(await vorschlag(2026)).toBeNull();
    },
    30_000,
  );

  it.each(["2027-01-01", "2027-07-01"])(
    "Kleinunternehmer ab der Gründung 2026, regelbesteuert ab %s: 2027 zählt der Stand am Jahresende, also monatlich (#4038; SKR03, Soll)",
    async (ende) => {
      await firma("SKR03", "soll");
      await kleinunternehmerBis(ende);
      await erloesKleinunternehmer("SKR03", "2026-09-10");
      expect(await zeitraum.frequencyOverview(2026, null)).toMatchObject({ kleinunternehmer: true });
      expect(await zeitraum.frequencyOverview(2027, null)).toMatchObject({ kleinunternehmer: false, suggestion: { frequency: "monatlich" } });
    },
    30_000,
  );

  it.each([
    ["SKR03", "ist", "2027-01-01"],
    ["SKR04", "soll", "2027-07-15"],
  ] as const)(
    "älterer Betrieb, Kleinunternehmer bis zum Wechsel: nur in dessen Jahr vierteljährlich statt befreit (#4093; %s, %s, regelbesteuert ab %s)",
    async (kontenrahmen, versteuerung, ab) => {
      await firma(kontenrahmen, versteuerung);
      await kleinunternehmerBis(ab);
      await erloesKleinunternehmer(kontenrahmen, "2026-09-10");
      expect(await zeitraum.frequencyOverview(2027, "2020-01-01")).toMatchObject({
        kleinunternehmer: false,
        previousYearTax: 0,
        suggestion: { frequency: "vierteljaehrlich", reason: expect.stringContaining("Abschn. 18.2 Abs. 2 Satz 3 UStAE") },
      });
      expect(await vorschlag(2028, "2020-01-01")).toMatchObject({ frequency: "keine" });
    },
    30_000,
  );

  it("Kleinunternehmer erst seit Januar, im Juli über der Grenze: auch das ist das Jahr des Wechsels (#4093; SKR04, Ist)", async () => {
    await firma("SKR04", "ist");
    await erloes("SKR04", "2026-09-10", 100_000);
    await kleinunternehmerBis("2027-07-15");
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update kleinunternehmer_changes set effective_date = '2027-01-02' where id = 1`;
      await tx`insert into kleinunternehmer_changes (id, effective_date, kleinunternehmer, explicit_date, source)
        values (0, '2020-01-01', false, false, 'setting')`;
    });
    expect(await vorschlag(2027, "2020-01-01")).toMatchObject({
      frequency: "vierteljaehrlich",
      reason: expect.stringContaining("Abschn. 18.2 Abs. 2 Satz 3 UStAE"),
    });
  }, 30_000);

  it("nie Kleinunternehmer: Befreiung wie bisher möglich (#4093; SKR03, Soll)", async () => {
    await firma("SKR03", "soll");
    await erloes("SKR03", "2026-09-10", 100_000);
    expect(await vorschlag(2027, "2020-01-01")).toMatchObject({ frequency: "keine" });
  }, 30_000);
});
