import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { EmployeeInput } from "./employees.ts";

const GGF: EmployeeInput = {
  vorname: "Erika",
  nachname: "Muster",
  strasse: "Lindenweg 1",
  plz: "93047",
  ort: "Regensburg",
  geburtsdatum: "1980-04-12",
  steuerId: "86095742719",
  steuerklasse: 1,
  konfession: null,
  art: "ggf",
  monatsgehalt: 4500_00,
  krankenversicherung: "gesetzlich",
  zusatzbeitrag: 290,
  kinderlosenzuschlag: true,
  statusfeststellung: "versicherungsfrei",
  eintritt: "2026-10-01",
  iban: "DE89 3704 0044 0532 0130 00",
};

const MINIJOB: EmployeeInput = {
  ...GGF,
  vorname: "Mia",
  nachname: "Aushilfe",
  steuerId: "57549285017",
  art: "minijob",
  monatsgehalt: 603_00,
  krankenkasse: "Techniker Krankenkasse",
  krankenkasseBetriebsnummer: "15027365",
  personengruppe: "109",
  beitragsgruppen: "6500",
  taetigkeitsschluessel: "431143111",
  svNummer: "12120480m123",
  u1Satz: 80,
  u2Satz: 22,
  kinderlosenzuschlag: false,
};

/**
 * Vorschlag für den Lohnsteuer-Anmeldungszeitraum (§ 41a Abs. 2 EStG): Eröffnung der Betriebsstätte ist die erste Buchung,
 * außer die Bücher beginnen mit einer Eröffnungsbuchung (#3892). Alle Beträge sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Lohnsteuer-Anmeldungszeitraum: Beginn des Betriebs (Postgres)", () => {
  let lohn: typeof import("./index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    lohn = await import("./index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", rechtsform: "gmbh" | "einzelunternehmen") {
    await leeren(sql)`truncate lsta_submissions, lsta_turnus, annual_submissions, accounting_transitions, journal_lines, journal_entries, year_closings,
      payslip_cancellations, payslips, payroll_runs, employees, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht Software', 'Hafenallee 3', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${kontenrahmen},
              ${versteuerung}, ${rechtsform})`;
  }

  const zeilen = (soll: string, haben: string) => [
    { account: soll, debit: 100_000, credit: 0, taxCode: null },
    { account: haben, debit: 0, credit: 100_000, taxCode: null },
  ];

  /** Buchung, mit der ein neuer Betrieb beginnt */
  async function ersteBuchung(date: string, bank: string, gegenkonto: string) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      buchhaltung.post(tx, await buchhaltung.openBooks(tx), {
        date,
        description: "Beginn",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: zeilen(bank, gegenkonto),
      }),
    );
  }

  /** Eröffnungsbuchung einer GmbH von Hand zum 1. Januar 2026 */
  const eroeffnen = (bank: string) =>
    buchhaltung.createManualEntry(actor, { date: "2026-01-01", description: "Eröffnung", kind: "eroeffnung", lines: zeilen(bank, "9000") }, "2026-01-05");

  async function abrechnen(employee: EmployeeInput, year: number, months: number[]) {
    await lohn.saveEmployee(actor, null, employee);
    for (const month of months) {
      const zahltag = `${year}-${month}-28`;
      await lohn.abrechnen(actor, { year, month, zahltag });
      const [entwurf] = await sql<{ id: string }[]>`select id from payslips where locked_at is null`;
      await lohn.festschreiben(actor, { id: entwurf!.id }, zahltag);
    }
  }

  const lohnsteuer = async () => (await sql<{ n: number }[]>`select sum(lohnsteuer)::int as n from payslips`)[0]!.n;

  it.each([
    ["SKR03", "soll", "1200", "1890"],
    ["SKR04", "ist", "1800", "2180"],
  ] as const)(
    "stornierte Eröffnung, Betrieb ab September: drei volle Monate auf das Jahr umgerechnet (GmbH, %s, %s)",
    async (kontenrahmen, versteuerung, bank, gegenkonto) => {
      await firma(kontenrahmen, versteuerung, "gmbh");
      await buchhaltung.reverseManualEntry(actor, await eroeffnen(bank), undefined, "2026-01-05");
      await ersteBuchung("2026-09-10", bank, gegenkonto);
      await abrechnen(GGF, 2026, [10, 11, 12]);
      // 3 × 788,91 €: ohne Umrechnung das Kalendervierteljahr (§ 41a Abs. 2 Satz 2 EStG), × 12 / 3 = 9.466,92 € der Monat
      expect(await lohnsteuer()).toBe(2366_73);
      expect(await lohn.turnusDesJahres(2027)).toMatchObject({
        turnus: "monatlich",
        eigen: false,
        vorschlag: { jahresbetrag: 9466_92, grund: expect.stringContaining("aus 3 Monaten auf das Jahr umgerechnet (§ 41a Abs. 2 Satz 3 EStG)") },
      });
    },
    60_000,
  );

  it("Wechsel zur Bilanz: jährlich wie ohne den Wechsel (Einzelunternehmen mit Minijob, SKR03, Ist)", async () => {
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    await firma("SKR03", "ist", "einzelunternehmen");
    await ersteBuchung("2026-09-10", "1200", "1890");
    await abrechnen(MINIJOB, 2026, [10, 11, 12]);
    const ohneWechsel = await lohn.turnusDesJahres(2027);
    await sql`insert into year_closings (year) values (2026)`;
    const { stand } = await bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2027-01-05");
    const balances = [{ account: "1200", saldo: 100_000 }];
    await bilanzFestschreiben(actor, { year: 2027, kind: "wechsel", stand, balances, corrections: [], bestaetigt: true }, "2027-01-05");
    expect(ohneWechsel).toMatchObject({ turnus: "jaehrlich", vorschlag: { jahresbetrag: 0 } });
    expect(await lohn.turnusDesJahres(2027)).toEqual(ohneWechsel);
  }, 60_000);

  it("Bücher beginnen mit einer Eröffnung im Vorjahr: die Lohnsteuer zählt für das ganze Jahr, nicht umgerechnet (GmbH, SKR04, Soll)", async () => {
    await firma("SKR04", "soll", "gmbh");
    await eroeffnen("1800");
    await abrechnen(GGF, 2026, [10, 11, 12]);
    expect(await lohn.turnusDesJahres(2027)).toMatchObject({ turnus: "vierteljaehrlich", vorschlag: { jahresbetrag: 2366_73 } });
  }, 60_000);
});
