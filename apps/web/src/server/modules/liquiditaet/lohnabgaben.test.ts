import type { LiquiditaetsPosten } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, AUSHILFE, dkbCsv, firma, GGF, MINIJOB } from "./test-liquiditaet.ts";

/*
 * Lohnsteuer und Beiträge zur Sozialversicherung in der Liquiditätsvorschau (#1381) gegen Postgres. Gegenproben mit dem,
 * was Haben an anderer Stelle zeigt: Lohnsteuer eines Zeitraums = Kz 83 und Frist der Lohnsteuer-Anmeldung, Beiträge
 * eines Monats = Gesamtsumme und Fälligkeit des Beitragsnachweises, offene gebuchte Posten = Saldo der Konten. Heute ist
 * Sonntag, der 29.11.2026; 13 Wochen reichen bis zum 27.02.2027. Für 2027 hat Haben noch keine Jahreswerte: fortgeschrieben.
 */

const HEUTE = "2026-11-29";

describe.skipIf(!testDatabaseUrl)("Liquiditätsvorschau: Lohnsteuer und Beiträge (Postgres)", () => {
  let sql: postgres.Sql;
  let lohn: typeof import("../lohn/index.ts");
  let sv: typeof import("../sv-meldungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  let adapter: typeof import("./lohn.ts");
  let kontext: typeof import("./kontext.ts");
  let liquiditaet: typeof import("./index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("../lohn/index.ts");
    sv = await import("../sv-meldungen/index.ts");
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
    await leeren(sql)`truncate payslip_cancellations, payslips, payroll_runs, employees, lsta_turnus, year_closings cascade`;
    await firma(sql, { rechtsform, kontenrahmen, versteuerung });
  }

  /** Rechnet den Monat für alle und schreibt die Entwürfe fest */
  async function monat(month: number, zahltag: string) {
    await lohn.abrechnen(ACTOR, { year: 2026, month, zahltag });
    for (const p of await sql<{ id: string }[]>`select id from payslips where year = 2026 and month = ${month} and locked_at is null`) {
      await lohn.festschreiben(ACTOR, { id: p.id }, zahltag < HEUTE ? zahltag : HEUTE);
    }
  }

  const laden = async (heute = HEUTE) => adapter.lohnPostenLaden(await kontext.ladeKontext(heute, "13w"));
  type Zeile = [datum: string, betrag: number, sicherheit: string, text: string, id: string];
  const kurz = (posten: LiquiditaetsPosten[], art: "lohnsteuer" | "sozialversicherung"): Zeile[] =>
    posten.filter((p) => p.quelle.art === art).map((p) => [p.datum, p.betrag, p.sicherheit, p.text, p.quelle.id]);
  const saldo = async (konto: string) =>
    Number((await sql`select coalesce(sum(credit - debit), 0)::int as s from journal_lines where account = ${konto}`)[0]!.s);
  /** Lohnsteuer, Soli und Kirchensteuer bzw. Beiträge der nicht stornierten Abrechnungen eines Monats */
  const summe = async (spalte: "lst" | "sv", month: number, nachname?: string) => {
    const rows = await sql<{ lst: number; sv: number }[]>`select coalesce(sum(p.lohnsteuer + p.soli + p.kirchensteuer), 0)::int as lst,
        coalesce(sum(p.sv_arbeitnehmer + p.sv_arbeitgeber), 0)::int as sv
      from payslips p join employees e on e.id = p.employee_id left join payslip_cancellations c on c.payslip_id = p.id
      where p.year = 2026 and p.month = ${month} and c.id is null and (${nachname ?? null}::text is null or e.nachname = ${nachname ?? null})`;
    return rows[0]![spalte];
  };
  const nachweis = async (month: number) => (await sv.ausfuellliste(2026, month, HEUTE)).beitragsnachweise;

  it("GmbH, SKR04, monatlich: Kz 83 und Beitragsnachweis, bezahlt aus 3730/3740, Storno; die Geschäftsführerin ohne Beiträge", async () => {
    await neu("gmbh", "SKR04", "soll");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, GGF);
    await lohn.saveEmployee(ACTOR, null, AUSHILFE);
    await lohn.saveLstaTurnus(ACTOR, { year: 2026, turnus: "monatlich" });
    await monat(10, "2026-10-30");
    await monat(11, "2026-11-30");

    // Lohnsteuer und Beiträge für Oktober bezahlt und im Bankabgleich zugeordnet; der erste Umsatz am 01.10. beginnt die Bankdaten
    const lstOktober = await summe("lst", 10);
    const svOktober = await summe("sv", 10);
    const euro = (c: number) => `-${(c / 100).toFixed(2).replace(".", ",")}`;
    await bank.importStatement(
      ACTOR,
      dkbCsv([
        ["01.10.26", "Gesellschafterin", "Einlage", "50.000,00"],
        ["28.10.26", "Minijob-Zentrale", "Beiträge 10/2026", euro(svOktober)],
        ["10.11.26", "Finanzamt Regensburg", "Lohnsteuer 10/2026", euro(lstOktober)],
      ]),
      null,
    );
    const umsatz = async (betrag: number) => (await sql<{ id: string }[]>`select id from bank_transactions where amount = ${betrag}`)[0]!.id;
    await bank.allocate(ACTOR, { kind: "sozialversicherung", transactionId: await umsatz(-svOktober), amount: -svOktober });
    await bank.allocate(ACTOR, { kind: "lohnsteuer", transactionId: await umsatz(-lstOktober), amount: -lstOktober });

    const r = await laden();
    const kz83 = (await lohn.lstaOverview({ year: 2026, zeitraum: 11 }, HEUTE)).kennzahlen!.kz83;
    const fristNovember = (await lohn.lstaOverview({ year: 2026, zeitraum: 11 }, HEUTE)).frist;
    const lstNovember = await summe("lst", 11);
    expect(kurz(r.posten, "lohnsteuer")).toEqual([
      // Gegenprobe: Betrag und Frist wie in der Lohnsteuer-Anmeldung November
      [fristNovember, kz83, "fest", "Lohnsteuer November 2026", "2026-11"],
      // Der Dezember aus den Stammdaten gerechnet, wie der November (gleiches Gehalt, gleiche Werte)
      ["2027-01-11", lstNovember, "erwartet", "Lohnsteuer Dezember 2026", "2026-12"],
      // Ohne Jahreswerte 2027 der November fortgeschrieben; Zahltag 29.01.2027
      ["2027-02-10", lstNovember, "geschaetzt", "Lohnsteuer Januar 2027", "2027-01"],
    ]);
    expect(fristNovember).toBe("2026-12-10");
    expect(kz83).toBe(lstNovember);

    const [november] = await nachweis(11);
    expect(november!.einzugsstelle.name).toBe("Minijob-Zentrale");
    expect(kurz(r.posten, "sozialversicherung")).toEqual([
      // Gegenprobe: Betrag und Fälligkeit wie im Beitragsnachweis; vorbei und gebucht, also überfällig in der Vorschau
      [november!.termine.faelligkeit, november!.summe, "fest", "Sozialversicherung November 2026 an Minijob-Zentrale", "2026-11"],
      ["2026-12-28", november!.summe, "erwartet", "Sozialversicherung Dezember 2026 an Minijob-Zentrale", "2026-12"],
      ["2027-01-27", november!.summe, "geschaetzt", "Sozialversicherung Januar 2027 an Minijob-Zentrale", "2027-01"],
      ["2027-02-24", november!.summe, "geschaetzt", "Sozialversicherung Februar 2027 an Minijob-Zentrale", "2027-02"],
    ]);
    // Gegenprobe: Was gebucht und offen ist, ist der Saldo der Konten
    expect(kz83).toBe(await saldo("3730"));
    expect(november!.summe).toBe(await saldo("3740"));
    expect(r.posten.some((p) => /Muster|Beispiel/.test(p.text))).toBe(false);

    const { vorschau } = await liquiditaet.liquiditaetsvorschau(HEUTE, "13w");
    const ueberfaellig = vorschau.zeitraeume.flatMap((z) => z.posten).find((p) => p.quelle.art === "sozialversicherung" && p.quelle.id === "2026-11");
    expect(ueberfaellig).toMatchObject({ datum: HEUTE, ueberfaellig: true, faellig: "2026-11-26" });

    // Storno von Max im November: Seine Beiträge (vorbei, nur noch Entwurf) fallen weg, die Lohnsteuer der Geschäftsführerin bleibt fest
    const [maxNov] = await sql<{ id: string }[]>`select p.id from payslips p join employees e on e.id = p.employee_id
      where e.nachname = 'Beispiel' and p.month = 11`;
    await lohn.stornieren(ACTOR, { id: maxNov!.id, grund: "Test" }, HEUTE);
    expect(await saldo("3740")).toBe(0);
    const nachStorno = await laden();
    expect(kurz(nachStorno.posten, "sozialversicherung").map((z) => z[0])).toEqual(["2026-12-28", "2027-01-27", "2027-02-24"]);
    expect(kurz(nachStorno.posten, "lohnsteuer")[0]).toEqual(["2026-12-10", await summe("lst", 11), "fest", "Lohnsteuer November 2026", "2026-11"]);
    expect(await saldo("3730")).toBe(await summe("lst", 11, "Muster"));
  });

  it("GmbH, SKR04, vierteljährlich: das Quartal zur Frist der Anmeldung, Kz 83 plus der gerechnete Dezember; Eröffnung auf 3730", async () => {
    await neu("gmbh", "SKR04", "soll");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, GGF);
    await lohn.saveEmployee(ACTOR, null, AUSHILFE);
    await lohn.saveLstaTurnus(ACTOR, { year: 2026, turnus: "vierteljaehrlich" });
    await monat(10, "2026-10-30");
    await monat(11, "2026-11-30");
    const anmeldung = await lohn.lstaOverview({ year: 2026, zeitraum: 44 }, HEUTE);
    const [quartal] = kurz((await laden()).posten, "lohnsteuer");
    expect(quartal!.slice(2)).toEqual(["erwartet", "Lohnsteuer 4. Quartal 2026", "2026-Q4"]);
    expect(quartal![0]).toBe(anmeldung.frist);
    // Der Dezember ist gerechnet wie der November (gleiches Gehalt, gleiche Werte)
    expect(quartal![1]).toBe(anmeldung.kennzahlen!.kz83 + (await summe("lst", 11)));
    expect(anmeldung.kennzahlen!.kz83).toBe(await saldo("3730"));
    // Im Januar gilt für die Lohnsteuer des Vorjahres dessen Turnus
    expect(kurz((await laden("2027-01-05")).posten, "lohnsteuer")[0]).toEqual(quartal);
    expect(kurz((await laden()).posten, "lohnsteuer").map((z) => z[3])).not.toContain("Lohnsteuer aus früheren Zeiträumen");

    // Lohnsteuer aus der Zeit vor Haben auf 3730: mit Bankdaten heute als früher offen, das Quartal bleibt
    await bank.importStatement(ACTOR, dkbCsv([["02.01.26", "Gesellschafterin", "Einlage", "10.000,00"]]), null);
    await manual.createManualEntry(
      ACTOR,
      {
        kind: "eroeffnung",
        date: "2026-01-01",
        description: "Eröffnung",
        lines: [
          { account: "9000", debit: 300_00, credit: 0 },
          { account: "3730", debit: 0, credit: 300_00 },
        ],
      },
      HEUTE,
    );
    const mitEroeffnung = kurz((await laden()).posten, "lohnsteuer");
    expect(mitEroeffnung).toContainEqual([HEUTE, 300_00, "fest", "Lohnsteuer aus früheren Zeiträumen", ""]);
    expect(mitEroeffnung).toContainEqual(quartal);
    expect(await saldo("3730")).toBe(anmeldung.kennzahlen!.kz83 + 300_00);
  });

  it("Einzelunternehmen, SKR03: Minijob mit Pauschsteuer an die Minijob-Zentrale, keine Lohnsteuer; zwei Minijobs", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    await lohn.saveEmployee(ACTOR, null, { ...MINIJOB, pauschsteuer: true });
    await lohn.saveEmployee(ACTOR, null, AUSHILFE);
    await lohn.saveLstaTurnus(ACTOR, { year: 2026, turnus: "monatlich" });
    await monat(11, "2026-11-30");
    const [pauschsteuer] = await sql<{ p: number }[]>`select p.pauschsteuer::int as p from payslips p join employees e on e.id = p.employee_id
      where e.nachname = 'Aushilfe'`;
    expect(pauschsteuer!.p).toBeGreaterThan(0);

    await bank.importStatement(ACTOR, dkbCsv([["02.01.26", "Inhaber", "Einlage", "10.000,00"]]), null);

    const r = await laden();
    const nachweise = await nachweis(11);
    const summeVon = (name: string) => nachweise.find((b) => b.einzugsstelle.name === name)!.summe;
    // Gegenprobe: je Einzugsstelle die Gesamtsumme des Beitragsnachweises, die Pauschsteuer bei der Minijob-Zentrale
    expect(kurz(r.posten, "sozialversicherung").filter((z) => z[4] === "2026-11")).toEqual([
      ["2026-11-26", summeVon("Minijob-Zentrale"), "fest", "Sozialversicherung November 2026 an Minijob-Zentrale", "2026-11"],
    ]);
    expect(summeVon("Minijob-Zentrale")).toBe(await saldo("1742"));
    expect(nachweise.find((b) => b.einzugsstelle.name === "Minijob-Zentrale")!.abschnitte.flatMap((a) => a.felder)).toContainEqual(
      expect.objectContaining({ name: "Einheitliche Pauschsteuer" }),
    );

    // Keine Lohnsteuer aus den beiden pauschal besteuerten Minijobs. Kz 83 der Anmeldung November ist dieselbe
    const kz83 = (await lohn.lstaOverview({ year: 2026, zeitraum: 11 }, HEUTE)).kennzahlen!.kz83;
    expect(kz83).toBe(await summe("lst", 11, "Beispiel"));
    expect(kz83).toBe(0);
    expect(kurz(r.posten, "lohnsteuer")).toEqual([]);
    expect(kurz(r.posten, "lohnsteuer").map((z) => z[3])).not.toContain("Lohnsteuer aus früheren Zeiträumen");
    expect(await saldo("1741")).toBe(kz83);
  });

  it("GmbH, SKR04: Lohnsteuer mit Soli und Kirchensteuer, aus der Abrechnung und gerechnet; Hinweis nur über den Beitragstermin", async () => {
    await neu("gmbh", "SKR04", "soll");
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    // Hohes Gehalt mit Kirchensteuer, damit Soli und Kirchensteuer nicht 0 sind; Lohn am 10. des Folgemonats
    await lohn.saveEmployee(ACTOR, null, { ...GGF, monatsgehalt: 15_000_00 });
    await lohn.saveLstaTurnus(ACTOR, { year: 2026, turnus: "monatlich" });
    await monat(10, "2026-11-10");
    const [p] = await sql<{ lst: number; soli: number; kist: number }[]>`select lohnsteuer::int as lst, soli::int as soli,
        kirchensteuer::int as kist from payslips where month = 10`;
    expect(p!.soli).toBeGreaterThan(0);
    expect(p!.kist).toBeGreaterThan(0);
    const r = await laden();
    expect(kurz(r.posten, "lohnsteuer").slice(0, 2)).toEqual([
      // Oktober gezahlt am 10.11.: Lohnsteuer November, gebucht
      ["2026-12-10", p!.lst + p!.soli + p!.kist, "fest", "Lohnsteuer November 2026", "2026-11"],
      // November aus den Stammdaten gerechnet, gleiches Gehalt: gleicher Betrag
      ["2027-01-11", p!.lst + p!.soli + p!.kist, "erwartet", "Lohnsteuer Dezember 2026", "2026-12"],
    ]);
    // Geschäftsführerinnen ohne SV im Februar 2027: Erika tritt aus (Teilmonat), Eva tritt ein (ohne Jahreswerte 2027 und
    // ohne frühere Abrechnung unbekannt). Zahltag und Lohnsteuer liegen nach dem Horizont, Beiträge haben sie keine
    const [erika] = await sql<{ id: string }[]>`select id from employees where nachname = 'Muster'`;
    await lohn.saveEmployee(ACTOR, erika!.id, { ...GGF, monatsgehalt: 15_000_00, austritt: "2027-02-15" });
    await lohn.saveEmployee(ACTOR, null, { ...GGF, vorname: "Eva", nachname: "Neu", steuerId: MINIJOB.steuerId, eintritt: "2027-02-01" });
    expect((await liquiditaet.liquiditaetsvorschau(HEUTE, "13w")).hinweise.filter((h) => h.includes("Februar 2027"))).toEqual([]);
    // Max tritt im Februar 2027 aus: Zahltag (10.03.) und Lohnsteuer liegen nach dem Horizont, seine Beiträge (24.02.) davor
    await lohn.saveEmployee(ACTOR, null, { ...AUSHILFE, austritt: "2027-02-15" });
    expect((await liquiditaet.liquiditaetsvorschau(HEUTE, "13w")).hinweise).toContain(
      "Eintritt oder Austritt im Februar 2027: Lohn, Lohnsteuer und Beiträge dieses Teilmonats kennt die Vorschau erst mit der Abrechnung.",
    );
  });

  it("Einzelunternehmen, SKR03: Lohnsteuer und Beiträge folgen dem Schalter; ein Austritt im Monat nennt der Hinweis einmal", async () => {
    await neu("einzelunternehmen", "SKR03", "ist");
    await lohn.saveEmployee(ACTOR, null, { ...AUSHILFE, austritt: "2026-12-15" });
    await lohn.abrechnen(ACTOR, { year: 2026, month: 11, zahltag: "2026-11-30" });
    // Automatisch aus: nur ein Entwurf
    expect((await laden()).posten).toEqual([]);
    await stammdaten.setLiquiditaetLohn(ACTOR, true);
    const r = await laden();
    expect(r.posten.map((p) => p.quelle.art).sort()).toEqual(["lohn"]);
    expect(r.hinweise).toEqual([
      "Eintritt oder Austritt im Dezember 2026: Lohn, Lohnsteuer und Beiträge dieses Teilmonats kennt die Vorschau erst mit der Abrechnung.",
    ]);
    await stammdaten.setLiquiditaetLohn(ACTOR, false);
    expect((await laden()).posten).toEqual([]);
  });
});
