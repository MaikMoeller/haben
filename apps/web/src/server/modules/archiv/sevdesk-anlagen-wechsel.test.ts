import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mitKontoart from "../../../../../../packages/import/test-fixtures/sevdesk/buchhaltung-1.0/asset-mit-kontoart.json";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { json, sevdeskFakeFetch } from "./test-sevdesk-api.ts";

/*
 * #472: Wechsel aus sevDesk mitten im Jahr. Die Anlagen kommen zum 01.01.2026, die offenen Posten zum 28.11.2026. Was
 * dazwischen angeschafft wurde, steht samt Beleg und Vorsteuer in sevDesk: Haben übernimmt es zum Anschaffungstag ohne
 * Beleg und schreibt ab dem Anschaffungsmonat ab. Varianten des erfundenen Pkw aus den Testdaten.
 */

const TOKEN = "0123456789abcdef0123456789abcdef";
const STICHTAG = "2026-01-01";
const actor = "test-user";
const pkw = mitKontoart.objects[0]!;
const am = (date: string) => `${date}T00:00:00+01:00`;
const SERVED = [
  { ...pkw, id: "ID_A", assetNumber: "2001", acquisitionDate: am("2026-08-14") },
  { ...pkw, id: "ID_S", assetNumber: "2002", acquisitionDate: am("2026-11-28") },
  { ...pkw, id: "ID_B", assetNumber: "2003", acquisitionDate: am("2026-11-29") },
  {
    ...pkw,
    id: "ID_G",
    assetNumber: "2004",
    acquisitionDate: am("2026-03-02"),
    usefulLife: "0",
    status: "500",
    purchasePrice: "799.00",
    purchasePriceAccounting: "799.00",
  },
];
const BELEG = "Am oder nach dem ersten Tag in Haben angeschafft: als Beleg mit der Kategorie Anlagegut buchen";

describe.skipIf(!testDatabaseUrl)("sevDesk: Anlagen beim Wechsel mitten im Jahr (Postgres)", () => {
  let sql: postgres.Sql;
  let sevdesk: typeof import("./sevdesk.ts");
  let anlagen: typeof import("./sevdesk-anlagen.ts");
  let assets: typeof import("../buchhaltung/assets.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    sevdesk = await import("./sevdesk.ts");
    anlagen = await import("./sevdesk-anlagen.ts");
    assets = await import("../buchhaltung/assets.ts");
    const importPkg = await import("@haben/import");
    sevdesk.setSevdeskClientFactory(
      (o) =>
        new importPkg.SevdeskClient({
          ...o,
          minIntervalMs: 0,
          maxRetries: 0,
          sleep: async () => {},
          fetch: sevdeskFakeFetch(({ path, url }) => {
            if (path === "/Asset") return json({ objects: url.searchParams.get("offset") === "0" ? SERVED : [] });
          }),
        }),
    );
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function company(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate asset_depreciations, assets, journal_lines, journal_entries, year_closings, company, sevdesk_connection cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform)
      values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', 'einzelunternehmen')`;
    await sevdesk.saveSevdeskKey(actor, TOKEN);
  }

  const statuses = async (opStichtag: string | null) =>
    (await anlagen.previewSevdeskAssets(STICHTAG, opStichtag)).rows.map((r) => [r.sevId, r.status, r.openingBookValue, r.grund]);

  for (const [kontenrahmen, versteuerung, pkwKonto, afaKonto] of [
    ["SKR03", "ist", "0320", "4832"],
    ["SKR04", "soll", "0520", "6222"],
  ] as const) {
    it(`${kontenrahmen}, ${versteuerung}: vor dem und am Stichtag angeschafft ohne Beleg mit AfA ab Anschaffung, danach als Beleg`, async () => {
      await company(kontenrahmen, versteuerung);
      expect(await statuses("2026-11-28")).toEqual([
        ["ID_A", "neu", 2_750_000, null],
        ["ID_S", "neu", 2_750_000, null],
        ["ID_B", "ausgeschlossen", null, BELEG],
        ["ID_G", "neu", 79_900, null],
      ]);
      expect(
        await anlagen.takeOverSevdeskAssets(
          actor,
          STICHTAG,
          [
            { sevId: "ID_A", kind: null },
            { sevId: "ID_G", kind: "edv" },
          ],
          "2026-11-28",
        ),
      ).toEqual({
        created: 2,
      });
      const rows = await sql`select note, method, opening_date::text as "opening", opening_book_value as "value" from assets order by note`;
      expect(rows.map((r) => ({ ...r }))).toEqual([
        { note: "Aus sevDesk: Anlage Nr. 2001, ID ID_A", method: "linear", opening: "2026-08-14", value: 2_750_000 },
        { note: "Aus sevDesk: Anlage Nr. 2004, ID ID_G", method: "gwg", opening: "2026-03-02", value: 79_900 },
      ]);
      expect(await sql`select id from journal_entries`).toHaveLength(0);

      await assets.bookDepreciation(actor, 2026, "2026-12-01");
      const [a] = await sql`select id from assets where note like '%ID ID_A'`;
      const lines = await sql`select e.date::text as date, l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${a!.id} order by e.date, l.debit desc`;
      // § 7 Abs. 1 Satz 4 EStG: August bis Dezember, 5 von 72 Monaten
      const afa = Math.round((2_750_000 * 5) / 72);
      expect(lines.map((r) => ({ ...r }))).toEqual([
        { date: "2026-08-14", account: pkwKonto, debit: 2_750_000, credit: 0 },
        { date: "2026-08-14", account: "9000", debit: 0, credit: 2_750_000 },
        { date: "2026-12-31", account: afaKonto, debit: afa, credit: 0 },
        { date: "2026-12-31", account: pkwKonto, debit: 0, credit: afa },
      ]);
      // GWG: ganz im Anschaffungsjahr (§ 6 Abs. 2 EStG)
      const [g] = await sql`select id from assets where note like '%ID ID_G'`;
      const [gwg] = await sql`select coalesce(sum(l.debit), 0)::int as afa from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${g!.id} and e.date = '2026-12-31'`;
      expect(gwg!.afa).toBe(79_900);
    });
  }

  it("übernommene Anlage bleibt übernommen, auch wenn der Stichtag der offenen Posten danach früher liegt", async () => {
    await company("SKR04", "ist");
    expect(await anlagen.takeOverSevdeskAssets(actor, STICHTAG, [{ sevId: "ID_A", kind: null }], "2026-11-28")).toEqual({ created: 1 });
    // Zum 30.06. gehörte die Anschaffung vom 14.08. in die Bücher von Haben; sie ist aber schon da
    const rows = (await anlagen.previewSevdeskAssets(STICHTAG, "2026-06-30")).rows;
    expect(rows.find((r) => r.sevId === "ID_A")).toMatchObject({ status: "vorhanden" });
    expect(rows.find((r) => r.sevId === "ID_S")).toMatchObject({ status: "ausgeschlossen", grund: BELEG });
  });

  it("dieselbe Anlage zweimal ausgewählt: nichts übernommen", async () => {
    await company("SKR03", "soll");
    await expect(
      anlagen.takeOverSevdeskAssets(
        actor,
        STICHTAG,
        [
          { sevId: "ID_A", kind: null },
          { sevId: "ID_A", kind: "kfz" },
        ],
        "2026-11-28",
      ),
    ).rejects.toThrow("zweimal ausgewählt");
    expect(await sql`select id from assets`).toHaveLength(0);
  });

  it("ungültiger Stichtag der offenen Posten: wie der vorgeschlagene, wie bei der Liste der offenen Posten", async () => {
    await company("SKR04", "ist");
    expect(await anlagen.previewSevdeskAssets(STICHTAG, "2099-12-30")).toEqual(await anlagen.previewSevdeskAssets(STICHTAG, null));
    // Ob ID_A übernehmbar ist, hängt vom vorgeschlagenen Stichtag und damit vom heutigen Tag ab; abgelehnt wird der gewählte nicht
    const meldung = await anlagen.takeOverSevdeskAssets(actor, STICHTAG, [{ sevId: "ID_A", kind: null }], "2099-12-30").then(
      ({ created }) => `${created} übernommen`,
      (e: Error) => e.message,
    );
    expect(meldung).not.toMatch(/Stichtag liegt vor heute/);
  });

  it("Wechsel zum 1. Januar: alles aus 2026 als Beleg in Haben", async () => {
    await company("SKR03", "ist");
    expect((await statuses("2025-12-31")).map(([id, status, , grund]) => [id, status, grund])).toEqual([
      ["ID_A", "ausgeschlossen", BELEG],
      ["ID_S", "ausgeschlossen", BELEG],
      ["ID_B", "ausgeschlossen", BELEG],
      ["ID_G", "ausgeschlossen", BELEG],
    ]);
    await expect(anlagen.takeOverSevdeskAssets(actor, STICHTAG, [{ sevId: "ID_A", kind: null }], "2025-12-31")).rejects.toThrow("als Beleg");
  });
});
