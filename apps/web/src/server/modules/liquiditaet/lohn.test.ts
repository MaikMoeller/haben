import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, AUSHILFE, dkbCsv, firma, GGF, MINIJOB } from "./test-liquiditaet.ts";

/*
 * Lohnauszahlung in der Liquiditätsvorschau (#1381) gegen Postgres: Abrechnungen, Läufe und Saldo der Lohnverbindlichkeit
 * aus dem Modul `lohn`, Zahlungen im Bankabgleich, Storno, Eröffnung, der Schalter in den Firmendaten. GmbH mit SKR04 und
 * Soll, Einzelunternehmen mit SKR03 und Ist. Heute ist Sonntag, der 29.11.2026; 13 Wochen reichen bis zum 27.02.2027.
 */

const HEUTE = "2026-11-29";

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Lohn (Postgres)", () => {
  let sql: postgres.Sql;
  let lohn: typeof import("../lohn/index.ts");
  let bank: typeof import("../bank/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  let adapter: typeof import("./lohn.ts");
  let kontext: typeof import("./kontext.ts");
  let liquiditaet: typeof import("./index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("../lohn/index.ts");
    bank = await import("../bank/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    manual = await import("../buchhaltung/manual.ts");
    adapter = await import("./lohn.ts");
    kontext = await import("./kontext.ts");
    liquiditaet = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function neu(rechtsform: "gmbh" | "einzelunternehmen", kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate payslip_cancellations, payslips, payroll_runs, employees, year_closings cascade`;
    await firma(sql, { rechtsform, kontenrahmen, versteuerung });
  }

  /** Rechnet den Monat für alle und schreibt die Entwürfe fest */
  async function monat(month: number, zahltag: string) {
    await lohn.abrechnen(ACTOR, { year: 2026, month, zahltag });
    for (const p of await sql<{ id: string }[]>`select id from payslips where year = 2026 and month = ${month} and locked_at is null`) {
      await lohn.festschreiben(ACTOR, { id: p.id }, zahltag < HEUTE ? zahltag : HEUTE);
    }
  }

  async function auszahlung(nachname: string, month: number): Promise<number> {
    const [p] = await sql<{ auszahlung: number }[]>`select p.auszahlung from payslips p join employees e on e.id = p.employee_id
      left join payslip_cancellations c on c.payslip_id = p.id where e.nachname = ${nachname} and p.month = ${month} and c.id is null`;
    return p!.auszahlung;
  }

  const laden = async (heute = HEUTE) => adapter.lohnPostenLaden(await kontext.ladeKontext(heute, "13w"));
  // Nur die Auszahlung; Lohnsteuer und Beiträge prüft lohnabgaben.test.ts
  const kurz = (r: Awaited<ReturnType<typeof adapter.lohnPostenLaden>>) =>
    r.posten.filter((p) => p.quelle.art === "lohn").map((p) => [p.datum, p.betrag, p.sicherheit, p.text, p.quelle.id]);
  const saldo = async (konto: string) =>
    Number((await sql`select coalesce(sum(credit - debit), 0)::int as s from journal_lines where account = ${konto}`)[0]!.s);

  it("GmbH, SKR04: gebuchte Monate mit dem offenen Teil aus 3720, Zahlung im Bankabgleich, Storno, Jahreswechsel fortgeschrieben", async () => {
    await neu("gmbh", "SKR04", "soll");
    await lohn.saveEmployee(ACTOR, null, GGF);
    await lohn.saveEmployee(ACTOR, null, AUSHILFE);
    await monat(10, "2026-10-30");
    await monat(11, "2026-11-30");
    const ggf = await auszahlung("Muster", 11);
    const max = await auszahlung("Beispiel", 11);
    expect([ggf, max, await auszahlung("Muster", 10)]).toEqual([expect.any(Number), expect.any(Number), ggf]);

    // Erikas Oktober ist bezahlt; der erste Umsatz am 01.10. ist der Beginn der Bankdaten
    await bank.importStatement(
      ACTOR,
      dkbCsv([
        ["01.10.26", "Gesellschafterin", "Einlage", "30.000,00"],
        ["30.10.26", "Erika Muster", "Gehalt 10/2026", `-${(ggf / 100).toFixed(2).replace(".", ",")}`],
      ]),
      null,
    );
    const [zahlung] = await sql<{ id: string }[]>`select id from bank_transactions where amount = ${-ggf}`;
    await bank.allocate(ACTOR, { kind: "lohn", transactionId: zahlung!.id, amount: -ggf });

    const r = await laden();
    expect(r.schalter).toEqual({ einstellung: null, automatisch: true, mitarbeiter: true });
    expect(kurz(r)).toEqual([
      // Vom Oktober ist nur Max offen: überfällig (die Vorschau rückt ihn auf heute)
      ["2026-10-30", max, "fest", "Löhne Oktober 2026", "2026-10"],
      ["2026-11-30", ggf + max, "fest", "Löhne November 2026", "2026-11"],
      ["2026-12-31", ggf + max, "erwartet", "Löhne Dezember 2026", "2026-12"],
      // Für 2027 hat Haben noch keine Jahreswerte: die letzte Abrechnung fortgeschrieben
      ["2027-01-29", ggf + max, "geschaetzt", "Löhne Januar 2027", "2027-01"],
      ["2027-02-26", ggf + max, "geschaetzt", "Löhne Februar 2027", "2027-02"],
    ]);
    // Gegenprobe: Was offen und gebucht ist, ist der Saldo von 3720
    expect(r.posten.filter((p) => p.quelle.art === "lohn" && p.datum < "2026-12-01").reduce((s, p) => s + p.betrag, 0)).toBe(await saldo("3720"));
    expect(r.posten.some((p) => /Muster|Beispiel/.test(p.text))).toBe(false);

    // Storno von Max im November: Der neue Entwurf zählt erwartet, der Saldo ohne ihn deckt Erikas November und Max’ Oktober
    const [maxNov] = await sql<{ id: string }[]>`select p.id from payslips p join employees e on e.id = p.employee_id
      where e.nachname = 'Beispiel' and p.month = 11`;
    await lohn.stornieren(ACTOR, { id: maxNov!.id, grund: "Test" }, HEUTE);
    expect(kurz(await laden()).slice(0, 2)).toEqual([
      ["2026-10-30", max, "fest", "Löhne Oktober 2026", "2026-10"],
      ["2026-11-30", ggf + max, "erwartet", "Löhne November 2026", "2026-11"],
    ]);

    // In der Vorschau: überfällig heute, mit dem eigentlichen Zahltag
    const { vorschau, lohn: schalter } = await liquiditaet.liquiditaetsvorschau(HEUTE, "13w");
    expect(schalter.automatisch).toBe(true);
    const oktober = vorschau.zeitraeume.flatMap((z) => z.posten).find((p) => p.quelle.art === "lohn" && p.quelle.id === "2026-10");
    expect(oktober).toMatchObject({ datum: HEUTE, ueberfaellig: true, faellig: "2026-10-30", betrag: max });
  });

  it("GmbH, SKR04: Eröffnung auf 3720 ohne Abrechnung dazu ist aus früheren Zeiträumen offen, eine Überzahlung lässt nichts offen", async () => {
    await neu("gmbh", "SKR04", "soll");
    await bank.importStatement(ACTOR, dkbCsv([["02.01.26", "Gesellschafterin", "Einlage", "10.000,00"]]), null);
    await manual.createManualEntry(
      ACTOR,
      {
        kind: "eroeffnung",
        date: "2026-01-01",
        description: "Eröffnung",
        lines: [
          { account: "9000", debit: 1500_00, credit: 0 },
          { account: "3720", debit: 0, credit: 1500_00 },
        ],
      },
      HEUTE,
    );
    // Automatisch zählt Lohn erst mit einer festgeschriebenen Abrechnung
    expect((await laden()).posten).toEqual([]);
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    expect((await laden()).posten).toEqual([
      {
        datum: HEUTE,
        betrag: 1500_00,
        richtung: "aus",
        text: "Löhne aus früheren Zeiträumen",
        quelle: { art: "lohn", id: "" },
        sicherheit: "fest",
        ueberfaellig: true,
      },
    ]);

    await bank.importStatement(ACTOR, dkbCsv([["05.01.26", "Erika Muster", "Gehalt 12/2025", "-1.600,00"]], "januar.csv"), null);
    const [zahlung] = await sql<{ id: string }[]>`select id from bank_transactions where amount = -160000`;
    await expect(bank.allocate(ACTOR, { kind: "lohn", transactionId: zahlung!.id, amount: -1600_00 })).rejects.toThrow();
    await bank.allocate(ACTOR, { kind: "lohn", transactionId: zahlung!.id, amount: -1500_00 });
    expect(await saldo("3720")).toBe(0);
    expect((await laden()).posten).toEqual([]);
  });

  it("Einzelunternehmen, SKR03: Schalter automatisch, an und aus, im Audit-Log; Entwurf erwartet, festgeschrieben fest", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await lohn.saveEmployee(ACTOR, null, MINIJOB);
    // Ohne Abrechnung: automatisch aus, die Karte steht wegen der Mitarbeiterin
    expect(await laden()).toEqual({ posten: [], hinweise: [], schalter: { einstellung: null, automatisch: false, mitarbeiter: true } });

    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    expect((await laden()).posten).toEqual([]);
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    const [audit] = await sql<{ actor: string; neu: { liquiditaet_lohn: boolean } }[]>`select actor, new_value as neu from audit_log
      where table_name = 'company' order by id desc limit 1`;
    expect(audit).toMatchObject({ actor: ACTOR, neu: { liquiditaet_lohn: true } });
    expect(kurz(await laden()).slice(0, 2)).toEqual([
      ["2026-11-30", 581_29, "erwartet", "Löhne November 2026", "2026-11"],
      ["2026-12-31", 581_29, "erwartet", "Löhne Dezember 2026", "2026-12"],
    ]);

    const [p] = await sql<{ id: string }[]>`select id from payslips`;
    await lohn.festschreiben(ACTOR, { id: p!.id }, HEUTE);
    await stammdaten.setLiquiditaetLohn(ACTOR, null);
    const r = await laden();
    expect(r.schalter).toEqual({ einstellung: null, automatisch: true, mitarbeiter: true });
    expect(kurz(r)[0]).toEqual(["2026-11-30", 581_29, "fest", "Löhne November 2026", "2026-11"]);
    expect(await saldo("1740")).toBe(581_29);

    await stammdaten.setLiquiditaetLohn(ACTOR, false);
    expect(await laden()).toEqual({ posten: [], hinweise: [], schalter: { einstellung: false, automatisch: true, mitarbeiter: true } });
    const bericht = await liquiditaet.liquiditaetsvorschau(HEUTE, "13w");
    expect(bericht.vorschau.zeitraeume.flatMap((z) => z.posten).filter((x) => x.quelle.art === "lohn")).toEqual([]);
  });

  it("Einzelunternehmen, SKR03: Eintritt im Monat als Hinweis, nach dem Austritt nichts, ohne Lauf kein Zahltag", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, { ...MINIJOB, austritt: "2026-12-31" });
    // Ohne Lauf kennt Haben keinen Zahltag; die Beiträge sind trotzdem fällig
    expect(kurz(await laden())).toEqual([]);

    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    await lohn.saveEmployee(ACTOR, null, { ...MINIJOB, vorname: "Tom", steuerId: "86095742719", svNummer: "12150702H456", eintritt: "2026-12-15" });
    const r = await laden();
    expect(kurz(r)).toEqual([
      ["2026-11-30", 581_29, "erwartet", "Löhne November 2026", "2026-11"],
      ["2026-12-31", 581_29, "erwartet", "Löhne Dezember 2026", "2026-12"],
      // Mia ist ausgetreten; Tom ab Januar 2027 ohne Jahreswerte und ohne eigene Abrechnung
    ]);
    expect(r.hinweise).toEqual([
      "Eintritt oder Austritt im Dezember 2026: Lohn, Lohnsteuer und Beiträge dieses Teilmonats kennt die Vorschau erst mit der Abrechnung.",
      "Für Januar 2027 lässt sich ein Lohn weder aus den Stammdaten rechnen noch aus einer früheren Abrechnung fortschreiben; er fehlt mit Lohnsteuer und Beiträgen.",
      "Für Februar 2027 lässt sich ein Lohn weder aus den Stammdaten rechnen noch aus einer früheren Abrechnung fortschreiben; er fehlt mit Lohnsteuer und Beiträgen.",
    ]);
    // Die Vorschau stellt den Hinweis zu den Einkommensteuer-Vorauszahlungen voran (#2739)
    const { EST_VORAUSZAHLUNG_UNBEKANNT } = await import("./vorauszahlungen.ts");
    expect((await liquiditaet.liquiditaetsvorschau(HEUTE, "13w")).hinweise).toEqual([EST_VORAUSZAHLUNG_UNBEKANNT, ...r.hinweise]);
  });

  it("Einzelunternehmen, SKR03: Ein Austritt im Lauf des Monats ist ein Hinweis, nicht fortgeschrieben", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, { ...MINIJOB, austritt: "2026-12-15" });
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    const r = await laden();
    expect(kurz(r)).toEqual([["2026-11-30", 581_29, "erwartet", "Löhne November 2026", "2026-11"]]);
    expect(r.hinweise).toEqual([
      "Eintritt oder Austritt im Dezember 2026: Lohn, Lohnsteuer und Beiträge dieses Teilmonats kennt die Vorschau erst mit der Abrechnung.",
    ]);
  });

  it("GmbH, SKR04: Fortgeschrieben wird die letzte Abrechnung mit dem Monatsgehalt, nicht eine mit anderem Entgelt", async () => {
    await neu("gmbh", "SKR04", "soll");
    await lohn.saveEmployee(ACTOR, null, GGF);
    await monat(10, "2026-10-30");
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    const [entwurf] = await sql<{ id: string }[]>`select id from payslips where month = 11`;
    await lohn.entwurfNeuBerechnen(ACTOR, { id: entwurf!.id, entgelt: 9000_00 });
    const oktober = await auszahlung("Muster", 10);
    const november = await auszahlung("Muster", 11);
    expect(november).toBeGreaterThan(oktober);
    const r = await laden();
    expect(kurz(r).filter((p) => p[2] === "geschaetzt")).toEqual([
      ["2027-01-29", oktober, "geschaetzt", "Löhne Januar 2027", "2027-01"],
      ["2027-02-26", oktober, "geschaetzt", "Löhne Februar 2027", "2027-02"],
    ]);
    // Oktober ist gebucht und offen, aber ohne Bankumsätze zählt sein vergangener Zahltag nicht
    expect(kurz(r)[0]).toEqual(["2026-11-30", november, "erwartet", "Löhne November 2026", "2026-11"]);
  });

  it("Einzelunternehmen, SKR03: vor der Lohnbuchung festgeschrieben zählt ganz; der Vormonat mit Zahltag im Folgemonat zählt", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, MINIJOB);
    // Oktober mit Zahltag am 10. des Folgemonats, als Entwurf
    await lohn.abrechnen(ACTOR, { year: 2026, month: 10, zahltag: "2026-11-10" });
    // Am 03.12.: der November ohne Abrechnung, sein Zahltag 10.12. liegt noch vor
    expect(kurz(await laden("2026-12-03"))[0]).toEqual(["2026-12-10", 581_29, "erwartet", "Löhne November 2026", "2026-11"]);

    // Eine Abrechnung, die vor der Lohnbuchung festgeschrieben wurde, hat keine Buchung: Sie zählt ganz, nicht nur der Saldo
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-12-10" });
    await sql`update payslips set pdf = ${Buffer.from([0])}, sha256 = ${"a".repeat(64)}, locked_at = now() where month = 11`;
    expect(await saldo("1740")).toBe(0);
    const r = await laden("2026-12-03");
    expect(kurz(r)[0]).toEqual(["2026-12-10", 581_29, "fest", "Löhne November 2026", "2026-11"]);
  });

  it("Einzelunternehmen, SKR03: Der Zahltag weicht dem Feiertag im Bundesland der Firma aus", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, MINIJOB);
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-06" });
    // Heilige Drei Könige am Mittwoch, 06.01.2027: Feiertag in Bayern, der Lohn kommt am Dienstag
    expect(kurz(await laden()).map((p) => p[0])).toContain("2027-01-05");
    await sql`update company set bundesland = 'NW'`;
    expect(kurz(await laden()).map((p) => p[0])).toContain("2027-01-06");
  });

  it("Einzelunternehmen, SKR03: Eine stornierte Abrechnung schaltet automatisch nicht ein", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await lohn.saveEmployee(ACTOR, null, MINIJOB);
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    const [p] = await sql<{ id: string }[]>`select id from payslips`;
    await lohn.festschreiben(ACTOR, { id: p!.id }, HEUTE);
    expect((await laden()).schalter.automatisch).toBe(true);
    await lohn.stornieren(ACTOR, { id: p!.id, grund: "Test" }, HEUTE);
    expect(await laden()).toEqual({ posten: [], hinweise: [], schalter: { einstellung: null, automatisch: false, mitarbeiter: true } });
  });

  it("GmbH, SKR04: Eine Sonderzahlung im selben Monat des Vorjahres nennt ein Hinweis, nur für Monate im Zeitraum", async () => {
    await neu("gmbh", "SKR04", "soll");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, GGF);
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    await lohn.abrechnen(ACTOR, { year: 2026, month: 12, zahltag: "2026-12-30" });
    const [dez] = await sql<{ id: string }[]>`select id from payslips where month = 12`;
    await lohn.entwurfNeuBerechnen(ACTOR, { id: dez!.id, entgelt: 9000_00 });
    // Abrechnungen des Vorjahres (für 2025 rechnet Haben nicht): November und Dezember mit, Oktober ohne Sonderzahlung, Juni
    // mit einer außerhalb des Zeitraums
    for (const [monat, brutto] of [
      [10, 6000_00],
      [11, 9000_00],
      [12, 9000_00],
      [6, 9000_00],
    ] as const) {
      await sql`insert into payslips (run_id, employee_id, year, month, zahltag, mitarbeiter, bestandteile, brutto, steuer_brutto, sv_brutto,
          pauschal_brutto, lohnsteuer, soli, kirchensteuer, sv_arbeitnehmer, sv_arbeitgeber, pauschsteuer, sv, netto, auszahlung, steuertage,
          sv_tage, stufe, gegenpruefen, hinweise)
        select run_id, employee_id, 2025, ${monat}, ${`2025-${String(monat).padStart(2, "0")}-28`}, mitarbeiter, bestandteile, ${brutto}, steuer_brutto,
          sv_brutto, pauschal_brutto, lohnsteuer, soli, kirchensteuer, sv_arbeitnehmer, sv_arbeitgeber, pauschsteuer, sv, netto, auszahlung,
          steuertage, sv_tage, stufe, gegenpruefen, hinweise
        from payslips where month = 11 and year = 2026`;
    }
    // Dezember 2026 hat seine Sonderzahlung schon in der Abrechnung
    expect((await laden()).hinweise).toEqual([
      "Im November des Vorjahres gab es eine Sonderzahlung; sie ist mit Lohnsteuer und Beiträgen hier nicht eingerechnet.",
    ]);
  });
});
