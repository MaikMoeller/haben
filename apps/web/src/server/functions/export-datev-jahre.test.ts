import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { jahrText } from "../../lib/jahre.ts";
import { leeren, ohneTrigger, setupTestDb, testDatabaseUrl } from "../test-db.ts";

// Die Serverfunktionen ohne Start-Laufzeit: Der Handler wird direkt aufgerufen
vi.mock("@tanstack/react-start", () => {
  const fn = () => {
    const kette = { middleware: () => kette, validator: () => kette, handler: (h: unknown) => h };
    return kette;
  };
  return { createServerFn: fn };
});
vi.mock("../middleware.ts", () => ({ authMiddleware: {}, readMiddleware: {} }));

const NOW = new Date("2026-10-02T10:00:00Z");
const KONTEN = {
  SKR03: { aufwand: "4900", gesellschafter: "0730" },
  SKR04: { aufwand: "6300", gesellschafter: "3510" },
} as const;

describe.skipIf(!testDatabaseUrl)("Jahre zur Auswahl beim DATEV-Export (Postgres, #4421)", () => {
  let sql: postgres.Sql;
  let actor: typeof import("../db/actor.ts");
  let ledger: typeof import("../modules/buchhaltung/ledger.ts");
  let auswertungen: typeof import("../modules/auswertungen/index.ts");
  let bereich: typeof import("./export.ts");

  beforeAll(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    sql = await setupTestDb();
    actor = await import("../db/actor.ts");
    ledger = await import("../modules/buchhaltung/ledger.ts");
    auswertungen = await import("../modules/auswertungen/index.ts");
    bereich = await import("./export.ts");
  }, 60_000);
  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  async function firma(kontenrahmen: keyof typeof KONTEN, versteuerung: "ist" | "soll", beginn: number, buchungen: string[]) {
    await leeren(sql)`truncate journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform,
                                   wirtschaftsjahr_beginn, datev_berater_nr, datev_mandant_nr)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB',
              ${kontenrahmen}, ${versteuerung}, 'gmbh', ${beginn}, '29098', '55003')`;
    const { aufwand, gesellschafter } = KONTEN[kontenrahmen];
    for (const date of buchungen) {
      await actor.withActor("test-user", async (tx) =>
        ledger.post(tx, await ledger.openBooks(tx), {
          date,
          description: `Aufwand ${date}`,
          sourceType: "document",
          sourceId: crypto.randomUUID(),
          lines: [
            { account: aufwand, debit: 12300, credit: 0, taxCode: null },
            { account: gesellschafter, debit: 0, credit: 12300, taxCode: null },
          ],
        }),
      );
    }
    // Das Änderungsprotokoll trägt die Uhr der Datenbank und ergäbe im Jahresarchiv sonst das Jahr, in dem der Test läuft
    await ohneTrigger(sql, (tx) => tx`update audit_log set at = ${NOW.toISOString()}`);
  }

  const auswahl = () => (bereich.getExportArea as unknown as () => Promise<{ archivJahre: number[]; datevJahre: number[] }>)();

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: Bei Beginn im Juli steht das laufende Wirtschaftsjahr 2026/27 zur Auswahl, der Stapel enthält die Buchung", async (rahmen, art) => {
    await firma(rahmen, art, 7, ["2026-08-10"]);
    const { datevJahre, archivJahre } = await auswahl();
    expect(datevJahre).toEqual([2027, 2026]);
    expect(datevJahre.map((jahr) => jahrText(jahr, { beginnMonat: 7 }))).toEqual(["2026/27", "2025/26"]);
    expect(archivJahre).toEqual([2026, 2025]);

    const stapel = parseDatevBuchungsstapel((await auswertungen.datevExport(2027, NOW)).bytes);
    expect(stapel.header).toMatchObject({ dateFrom: "2026-07-01", dateTo: "2027-06-30" });
    expect(stapel.bookings.map((b) => [b.date, b.amount])).toEqual([["2026-08-10", 12300]]);
  });

  it("ordnet ältere Buchungen bei Beginn im Juli ihrem Wirtschaftsjahr zu", async () => {
    await firma("SKR03", "ist", 7, ["2022-06-30", "2023-07-01"]);
    expect((await auswahl()).datevJahre).toEqual([2027, 2026, 2024, 2022]);
  });

  it("bietet kein Jahr an, das der Download ablehnt", async () => {
    await firma("SKR03", "ist", 7, ["2100-06-30", "2100-07-01"]);
    expect((await auswahl()).datevJahre).toEqual([2100, 2027, 2026]);
  });

  it.each([
    { beginn: 7, heute: "2027-06-30", jahre: [2027, 2026] },
    { beginn: 7, heute: "2027-07-01", jahre: [2028, 2027] },
    { beginn: 2, heute: "2027-01-31", jahre: [2027, 2026] },
    { beginn: 2, heute: "2027-02-01", jahre: [2028, 2027] },
  ])("wechselt bei Beginn im Monat $beginn das laufende Wirtschaftsjahr am ersten Tag dieses Monats ($heute)", async ({ beginn, heute, jahre }) => {
    await firma("SKR04", "soll", beginn, []);
    vi.setSystemTime(new Date(`${heute}T10:00:00Z`));
    try {
      expect((await auswahl()).datevJahre).toEqual(jahre);
    } finally {
      vi.setSystemTime(NOW);
    }
  });

  it("nennt im Kalenderjahr dieselben Jahre wie bisher, auch das eines Belegs ohne Buchung", async () => {
    await firma("SKR04", "soll", 1, ["2023-08-10", "2026-08-10"]);
    await sql`insert into documents (sha256, filename, mime_type, size, net, tax, gross, document_date)
      values (${"f".repeat(64)}, 'beleg.pdf', 'application/pdf', 6, 0, 0, 0, '2021-01-03')`;
    expect((await auswahl()).datevJahre).toEqual([2026, 2025, 2023, 2021]);
  });
});
