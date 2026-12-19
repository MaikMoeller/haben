import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * DATEV-Export im Wirtschaftsjahr (Refs #2880): GmbH mit Beginn Oktober, das Jahr 2026 läuft vom 01.10.2025 bis
 * 30.09.2026. DATEV schreibt das Belegdatum ohne Jahr (TTMM) und leitet es aus dem Wirtschaftsjahresbeginn im Kopf ab
 * (Dok.-Nr. 1003221, Kopf Feld 13 WJ-Beginn); stimmt der Beginn nicht, landet der Oktober im falschen Jahr.
 */
describe.skipIf(!testDatabaseUrl)("DATEV-Export im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let datev: typeof import("./datev-export.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    datev = await import("./datev-export.ts");
    ledger = await import("../buchhaltung/ledger.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate journal_lines, journal_entries, datev_personenkonten, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn, datev_berater_nr, datev_mandant_nr)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10, '29098', '55003')`;
  }

  async function book(date: string, aufwand: string, gesellschafter: string, betrag: number) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: `Aufwand ${date}`,
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: aufwand, debit: betrag, credit: 0, taxCode: null },
          { account: gesellschafter, debit: 0, credit: betrag, taxCode: null },
        ],
      }),
    );
  }

  it.each([
    ["SKR03", "ist", { aufwand: "4900", gesellschafter: "0730" }],
    ["SKR04", "soll", { aufwand: "6300", gesellschafter: "3510" }],
  ] as const)(
    "%s, %s: Stapel vom 01.10. bis 30.09., Kopf mit Beginn Oktober, Monate und Quartale im Wirtschaftsjahr",
    async (kontenrahmen, versteuerung, k) => {
      await setup(kontenrahmen, versteuerung);
      await book("2025-09-30", k.aufwand, k.gesellschafter, 100);
      await book("2025-10-01", k.aufwand, k.gesellschafter, 200);
      await book("2025-12-31", k.aufwand, k.gesellschafter, 300);
      await book("2026-09-30", k.aufwand, k.gesellschafter, 400);
      await book("2026-10-01", k.aufwand, k.gesellschafter, 500);

      const jahr = await datev.datevExport(2026, new Date(2026, 10, 5));
      expect(jahr.filename).toBe("EXTF_Buchungsstapel_2026.csv");
      const stack = parseDatevBuchungsstapel(jahr.bytes);
      expect(stack.header).toMatchObject({ fiscalYearStart: "2025-10-01", dateFrom: "2025-10-01", dateTo: "2026-09-30" });
      expect(stack.bookings.map((b) => [b.date, b.amount])).toEqual([
        ["2025-10-01", 200],
        ["2025-12-31", 300],
        ["2026-09-30", 400],
      ]);

      // Monat Oktober im Jahr 2026 ist Oktober 2025; der Kopf nennt weiter den Beginn des Wirtschaftsjahres
      const oktober = await datev.datevExport(2026, new Date(2026, 10, 5), undefined, "m10");
      expect(oktober.filename).toBe("EXTF_Buchungsstapel_2025-10.csv");
      const oktoberStack = parseDatevBuchungsstapel(oktober.bytes);
      expect(oktoberStack.header).toMatchObject({ fiscalYearStart: "2025-10-01", dateFrom: "2025-10-01", dateTo: "2025-10-31" });
      expect(oktoberStack.bookings.map((b) => b.date)).toEqual(["2025-10-01"]);

      // 1. Quartal des Wirtschaftsjahres: Oktober bis Dezember 2025
      const q1 = await datev.datevExport(2026, new Date(2026, 10, 5), undefined, "q1");
      expect(q1.filename).toBe("EXTF_Buchungsstapel_2026-Q1.csv");
      expect(parseDatevBuchungsstapel(q1.bytes).bookings.map((b) => b.date)).toEqual(["2025-10-01", "2025-12-31"]);
    },
  );

  it("Personenkonten: gebuchte Jahre und laufendes Jahr im Wirtschaftsjahr", async () => {
    await setup("SKR03", "ist");
    await book("2025-09-30", "4900", "0730", 100);
    await book("2026-10-01", "4900", "0730", 100);
    expect(await datev.gebuchteJahre()).toEqual([2025, 2027]);
    // Am 05.10.2026 läuft schon das Jahr 2027; der Wechsel ab 2027 betrifft dessen Buchung
    expect((await datev.datevNumbers(new Date(2026, 9, 5, 12))).aktuellesJahr).toBe(2027);
    await expect(datev.saveDatevNumbers(actor, { beraterNr: "29098", mandantNr: "55003", personenkontenAb: 2027 }, new Date(2026, 9, 5, 12))).rejects.toThrow(
      "Die Änderung betrifft den Buchungsstapel für 2027",
    );
  });
});
