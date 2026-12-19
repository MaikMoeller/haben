import { bwaZeitraum } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * BWA nach Form 01 im Wirtschaftsjahr (Refs #2880): GmbH mit Beginn Oktober, das Jahr 2026 läuft vom 01.10.2025 bis
 * 30.09.2026. „Kumuliert“ zählt ab dem 01.10., nicht ab dem 1. Januar. Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("BWA im Wirtschaftsjahr (Postgres)", () => {
  let sql: postgres.Sql;
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let bwa: typeof import("./bwa.ts");
  const actor = "test-user";
  const OKTOBER = { beginnMonat: 10 };

  beforeAll(async () => {
    sql = await setupTestDb();
    ledger = await import("../buchhaltung/ledger.ts");
    bwa = await import("./bwa.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function setup(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate journal_lines, journal_entries, asset_depreciations, assets, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn)
      values (1, 'Nordlicht GmbH', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', 10)`;
  }

  async function erloes(date: string, betrag: number, k: { erloese: string; gesellschafter: string }) {
    const { withActor } = await import("../../db/actor.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: `Erlös ${date}`,
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: k.gesellschafter, debit: betrag, credit: 0, taxCode: null },
          { account: k.erloese, debit: 0, credit: betrag, taxCode: null },
        ],
      }),
    );
  }

  const umsatz = (bericht: Awaited<ReturnType<typeof bwa.bwaBericht>>) => bericht.zeilen.find((z) => z.key === "umsatzerloese")!;

  it.each([
    ["SKR03", "ist", { erloese: "8400", gesellschafter: "0730" }],
    ["SKR04", "soll", { erloese: "4400", gesellschafter: "3510" }],
  ] as const)("%s, %s: Jahr vom 01.10. bis 30.09., kumuliert ab dem 01.10.", async (kontenrahmen, versteuerung, k) => {
    await setup(kontenrahmen, versteuerung);
    await erloes("2025-09-30", 1_000, k);
    await erloes("2025-10-01", 20_000, k);
    await erloes("2025-11-15", 300_000, k);
    await erloes("2026-09-30", 4_000_000, k);
    await erloes("2026-10-01", 50_000_000, k);

    const november = await bwa.bwaBericht(bwaZeitraum("monat", 2026, 11, OKTOBER), "keiner");
    expect(november.kapitalgesellschaft).toBe(true);
    expect(november.zeitraum).toEqual({ von: "2025-11-01", bis: "2025-11-30" });
    expect(november.kumuliert).toEqual({ von: "2025-10-01", bis: "2025-11-30" });
    expect(umsatz(november)).toMatchObject({ betrag: 300_000, kumuliert: 320_000 });

    const jahr = await bwa.bwaBericht(bwaZeitraum("jahr", 2026, 1, OKTOBER), "vorjahr");
    expect(jahr.zeitraum).toEqual({ von: "2025-10-01", bis: "2026-09-30" });
    expect(umsatz(jahr)).toMatchObject({ betrag: 4_320_000, kumuliert: 4_320_000, vergleich: 1_000, vergleichKumuliert: 1_000 });
  });
});
