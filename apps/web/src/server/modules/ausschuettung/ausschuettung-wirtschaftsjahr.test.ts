import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Ausschüttung einer GmbH mit Wirtschaftsjahr ab Oktober (#2880): Der Beschluss vom 10.11.2026 liegt im Jahr 2027
 * (01.10.2026 bis 30.09.2027). Gesellschafter und Bestände kommen aus diesem Wirtschaftsjahr, die Leistung zählt zu ihm;
 * die Kapitalertragsteuer bleibt beim Kalenderjahr des Zuflusses. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Ausschüttung im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let a: typeof import("./ausschuettung.ts");
  let bescheinigung: typeof import("./steuerbescheinigung.ts");
  let kst: typeof import("../koerperschaft/koerperschaft.ts");
  let manual: typeof import("../buchhaltung/manual.ts");
  const actor = "test-user";
  const today = "2026-12-01";

  beforeAll(async () => {
    sql = await setupTestDb();
    a = await import("./ausschuettung.ts");
    bescheinigung = await import("./steuerbescheinigung.ts");
    kst = await import("../koerperschaft/koerperschaft.ts");
    manual = await import("../buchhaltung/manual.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it.each([
    ["SKR03", "ist", { bank: "1200", kapital: "0800", vortrag: "0860" }],
    ["SKR04", "soll", { bank: "1800", kapital: "2900", vortrag: "2970" }],
  ] as const)("%s, %s: Gesellschafter und Leistung im Wirtschaftsjahr des Beschlusses", async (kontenrahmen, versteuerung, k) => {
    await leeren(sql)`truncate journal_lines, journal_entries, corporate_tax_inputs, company cascade`;
    await sql.begin(async (tx) => {
      for (const table of ["year_closings", "kapest_submissions", "dividends"]) {
        await tx.unsafe(`alter table ${table} disable trigger ${table}_append_only`);
        await tx.unsafe(`delete from ${table}`);
        await tx.unsafe(`alter table ${table} enable trigger ${table}_append_only`);
      }
    });
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '93047', 'Regensburg', 'rechnung@example.com', '0941 12345', '198/113/10010', 'BY',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
    await manual.createManualEntry(
      actor,
      {
        kind: "eroeffnung",
        date: "2026-10-01",
        description: "Eröffnungsbilanz",
        lines: [
          { account: k.bank, debit: 5_000_000, credit: 0 },
          { account: k.kapital, debit: 0, credit: 2_500_000 },
          { account: k.vortrag, debit: 0, credit: 2_500_000 },
        ],
      },
      today,
    );
    await kst.saveKapgErklaerungAngaben(actor, 2027, {
      anteilseigner: [{ name: "Erika Muster", strasse: "Weg 1", plzOrt: "93047 Regensburg", idnr: "86095742719", beteiligung: 2_500_000, anteil: 10_000 }],
    });

    const input = { geschaeftsjahr: 2026, beschluss: "2026-11-10", brutto: 1_000_000 };
    const v = await a.ausschuettungVorschlag(input);
    expect(v.issues).toEqual([]);
    expect(v.empfaenger.map((e) => [e.name, e.brutto])).toEqual([["Erika Muster", 1_000_000]]);
    // Ein Geschäftsjahr nach dem des Beschlusses
    expect((await a.ausschuettungVorschlag({ ...input, geschaeftsjahr: 2028 })).issues).toContain(
      "Das Geschäftsjahr 2028 liegt nach dem Jahr des Beschlusses.",
    );

    const id = await a.createAusschuettung(actor, input, today);
    expect((await a.dividendsOfYear(2027)).map((d) => d.id)).toEqual([id]);
    expect(await a.dividendsOfYear(2026)).toEqual([]);
    expect(Object.keys(await bescheinigung.steuerbescheinigungenDesJahres(2027, today))).toEqual([id]);
  });
});
