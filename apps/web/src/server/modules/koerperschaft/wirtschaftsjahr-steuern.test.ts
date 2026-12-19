import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Körperschaft- und Gewerbesteuer einer GmbH mit Wirtschaftsjahr ab Oktober (#2880): Das Jahr 2026 läuft vom 01.10.2025
 * bis 30.09.2026. Die Steuern rechnen aus den Buchungen dieses Wirtschaftsjahres, die Rückstellung steht am 30.09.2026,
 * und eine Gründung muss im Wirtschaftsjahr liegen. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Steuern der GmbH im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let kst: typeof import("./koerperschaft.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  const actor = "test-user";
  const today = "2026-12-10";

  beforeAll(async () => {
    sql = await setupTestDb();
    kst = await import("./koerperschaft.ts");
    ledger = await import("../buchhaltung/ledger.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function book(date: string, lines: [string, number, number][]) {
    const { withActor } = await import("../../db/actor.ts");
    return withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Test",
        sourceType: "document",
        sourceId: globalThis.crypto.randomUUID(),
        lines: lines.map(([account, debit, credit]) => ({ account, debit, credit, taxCode: null })),
      }),
    );
  }

  it.each([
    ["SKR03", "ist", { bank: "1200", erloes: "8400", ust: "1776", rKst: "0963", rGewst: "0956" }],
    ["SKR04", "soll", { bank: "1800", erloes: "4400", ust: "3806", rKst: "3040", rGewst: "3035" }],
  ] as const)("%s, %s: Steuern aus dem Wirtschaftsjahr, Rückstellung zum 30.09., Gründung im Wirtschaftsjahr", async (kontenrahmen, versteuerung, k) => {
    await leeren(sql)`truncate journal_lines, journal_entries, corporate_tax_inputs, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
    // Erlöse je 10.000 € im Oktober 2025 und im September 2026 (Jahr 2026), 50.000 € im Oktober 2026 (Jahr 2027)
    const erloes = (date: string, netto: number) =>
      book(date, [
        [k.bank, netto + (netto * 19) / 100, 0],
        [k.erloes, 0, netto],
        [k.ust, 0, (netto * 19) / 100],
      ]);
    await erloes("2025-10-15", 1_000_000);
    await erloes("2026-09-15", 1_000_000);
    await erloes("2026-10-05", 5_000_000);

    await kst.saveKapgAngaben(actor, 2026, { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 });
    const s = (await kst.kapgSteuernJahr(2026))!.steuern!;
    expect(s.jahresergebnis).toBe(2_000_000);
    expect(s.kst).toBe(300_000);

    await kst.bookSteuerrueckstellungen(actor, 2026, today);
    const rueckstellung = await sql`select e.date::text as date, l.account from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.description = 'Steuerrückstellungen 2026' and l.credit > 0 order by l.account`;
    expect(rueckstellung.map((r) => [r.date, r.account])).toEqual(
      [
        ["2026-09-30", k.rGewst],
        ["2026-09-30", k.rKst],
      ].sort((a, b) => a[1]!.localeCompare(b[1]!)),
    );
    await expect(kst.bookSteuerrueckstellungen(actor, 2026, today)).rejects.toThrow("keine Steuerrückstellung");

    const angaben = {
      anteilseigner: [{ name: "Erika Muster", strasse: "Weg 1", plzOrt: "93047 Regensburg", idnr: "86095742719", beteiligung: 2_500_000, anteil: 10_000 }],
    };
    await expect(kst.saveKapgErklaerungAngaben(actor, 2026, { ...angaben, gruendung: "2026-10-01" })).rejects.toThrow("nicht in 2026");
    await kst.saveKapgErklaerungAngaben(actor, 2026, { ...angaben, gruendung: "2025-10-15" });
  });
});
