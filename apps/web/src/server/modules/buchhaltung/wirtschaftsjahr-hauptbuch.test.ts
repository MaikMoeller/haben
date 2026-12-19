import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Hauptbuch im Wirtschaftsjahr (Refs #2880): Eine GmbH mit Beginn Oktober bucht, sperrt, trägt vor und listet Salden im
 * Wirtschaftsjahr 01.10. bis 30.09.; „Jahr“ ist das Kalenderjahr des Endes. Den Beginnmonat setzt der Test in den
 * Firmendaten, die Oberfläche dafür kommt mit #2881.
 */
describe.skipIf(!testDatabaseUrl)("Hauptbuch im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let ledger: typeof import("./ledger.ts");
  const actor = "test-user";
  const OKTOBER = { beginnMonat: 10 };

  beforeAll(async () => {
    sql = await setupTestDb();
    ledger = await import("./ledger.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate journal_lines, journal_entries, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
  }

  async function book(date: string, lines: [string, number, number][]) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: "Test",
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: lines.map(([account, debit, credit]) => ({ account, debit, credit, taxCode: null })),
      }),
    );
  }

  const row = (rows: Awaited<ReturnType<typeof ledger.saldenliste>>, account: string) => rows.find((r) => r.account === account);

  it("Zeitraum: Jahr 2026 ist 01.10.2025 bis 30.09.2026, Monate im Kalenderjahr ihres Tages, Quartale ab Oktober", () => {
    expect(ledger.ledgerRange(OKTOBER, 2026)).toEqual({ from: "2025-10-01", to: "2026-10-01" });
    expect(ledger.ledgerRange(OKTOBER, 2026, "m10")).toEqual({ from: "2025-10-01", to: "2025-11-01" });
    expect(ledger.ledgerRange(OKTOBER, 2026, "m12")).toEqual({ from: "2025-12-01", to: "2026-01-01" });
    expect(ledger.ledgerRange(OKTOBER, 2026, "m9")).toEqual({ from: "2026-09-01", to: "2026-10-01" });
    expect(ledger.ledgerRange(OKTOBER, 2026, "q1")).toEqual({ from: "2025-10-01", to: "2026-01-01" });
    expect(ledger.ledgerRange(OKTOBER, 2026, "q4")).toEqual({ from: "2026-07-01", to: "2026-10-01" });
    // Kalenderjahr wie bisher
    expect(ledger.ledgerRange({ beginnMonat: 1 }, 2026, "q4")).toEqual({ from: "2026-10-01", to: "2027-01-01" });
    expect(ledger.ledgerRange({ beginnMonat: 1 }, 2026)).toEqual({ from: "2026-01-01", to: "2027-01-01" });
    // Von–bis über den Jahreswechsel im Wirtschaftsjahr, nicht über den 30.09.
    expect(ledger.ledgerRangeVonBis(OKTOBER, { von: "2025-12-01", bis: "2026-01-31" })).toEqual({ from: "2025-12-01", to: "2026-02-01" });
    expect(() => ledger.ledgerRangeVonBis(OKTOBER, { von: "2026-09-01", bis: "2026-10-31" })).toThrow("im selben Wirtschaftsjahr");
  });

  describe.each([
    ["SKR03", { aufwand: "4900", gesellschafter: "0730", verlust: "0868" }],
    ["SKR04", { aufwand: "6300", gesellschafter: "3510", verlust: "2978" }],
  ] as const)("%s", (kontenrahmen, k) => {
    it.each(["ist", "soll"] as const)(
      "%s: Saldenliste und Kontenblatt im Wirtschaftsjahr, Vortrag am 01.10.",
      async (versteuerung) => {
        await setup(kontenrahmen, versteuerung);
        await book("2025-09-30", [
          [k.aufwand, 1_000, 0],
          [k.gesellschafter, 0, 1_000],
        ]);
        await book("2025-10-01", [
          [k.aufwand, 10_000, 0],
          [k.gesellschafter, 0, 10_000],
        ]);
        await book("2026-09-30", [
          [k.aufwand, 5_000, 0],
          [k.gesellschafter, 0, 5_000],
        ]);
        await book("2026-10-01", [
          [k.aufwand, 2_000, 0],
          [k.gesellschafter, 0, 2_000],
        ]);

        // Wirtschaftsjahr 2026: 01.10.2025 bis 30.09.2026, Vortrag aus 2025 (endet 30.09.2025)
        const jahr2026 = await ledger.saldenliste(ledger.ledgerRange(OKTOBER, 2026));
        expect(row(jahr2026, k.aufwand)).toMatchObject({ eroeffnung: 0, soll: 15_000, saldo: 15_000 });
        expect(row(jahr2026, k.gesellschafter)).toMatchObject({ eroeffnung: -1_000, vortrag: -1_000, haben: 15_000, saldo: -16_000 });
        expect(row(jahr2026, k.verlust)).toMatchObject({ eroeffnung: 1_000, saldo: 1_000 });

        // Wirtschaftsjahr 2027 beginnt am 01.10.2026: Erfolgskonten bei null, Ergebnis vorgetragen
        const jahr2027 = await ledger.saldenliste(ledger.ledgerRange(OKTOBER, 2027));
        expect(row(jahr2027, k.aufwand)).toMatchObject({ eroeffnung: 0, soll: 2_000, saldo: 2_000 });
        expect(row(jahr2027, k.verlust)).toMatchObject({ eroeffnung: 16_000 });

        // Summen- und Saldenliste September 2026: Verkehrszahlen ab 01.10.2025
        expect(row(await ledger.saldenliste(ledger.ledgerRange(OKTOBER, 2026, "m9")), k.aufwand)).toMatchObject({
          eroeffnung: 10_000,
          soll: 5_000,
          sollJahr: 15_000,
          saldo: 15_000,
        });
        const blatt = await ledger.kontenblatt(k.aufwand, ledger.ledgerRange(OKTOBER, 2026, "m9"));
        expect(blatt).toMatchObject({ eroeffnung: 10_000, soll: 5_000, saldo: 15_000 });
      },
      30_000,
    );
  });

  it("sperrt nach dem Abschluss 2026 den 30.09.2026 und lässt den 01.10.2026 offen", async () => {
    await setup("SKR03", "ist");
    await book("2026-09-30", [
      ["4900", 1_000, 0],
      ["0730", 0, 1_000],
    ]);
    await sql`insert into year_closings (year) values (2026)`;
    const { db } = await import("../../db/index.ts");
    const books = { kontenrahmen: "SKR03" as const, wirtschaftsjahrBeginn: 10 };
    expect(await ledger.datumGesperrt(db, books, "2026-09-30")).toBe("Das Jahr 2026 ist abgeschlossen; Buchungen mit Datum darin sind nicht mehr möglich.");
    expect(await ledger.datumGesperrt(db, books, "2025-10-01")).toContain("Das Jahr 2026 ist abgeschlossen");
    expect(await ledger.datumGesperrt(db, books, "2026-10-01")).toBeNull();
    await book("2026-10-01", [
      ["4900", 1_000, 0],
      ["0730", 0, 1_000],
    ]);
  });
});
