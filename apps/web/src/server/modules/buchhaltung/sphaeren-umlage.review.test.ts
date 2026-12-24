import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Review #3681: Regeln der Umlage aus dem Beschluss in #3680, Werte von Hand gerechnet */
describe.skipIf(!testDatabaseUrl).each([
  { rahmen: "SKR03", aufwand: "4900", ertrag: "8400", verbindlichkeiten: "1600", zwischen: "1590" },
  { rahmen: "SKR04", aufwand: "6300", ertrag: "4400", verbindlichkeiten: "3300", zwischen: "1370" },
] as const)("Review Umlage $rahmen", ({ rahmen, aufwand, ertrag, verbindlichkeiten, zwischen }) => {
  let sql: postgres.Sql;
  let umlage: typeof import("./sphaeren-umlage.ts");
  let manual: typeof import("./manual.ts");
  let berichte: typeof import("../auswertungen/index.ts");
  const ziele = [
    { code: "1", punkte: 7000 },
    { code: "3", punkte: 3000 },
  ];
  beforeAll(async () => {
    sql = await setupTestDb();
    umlage = await import("./sphaeren-umlage.ts");
    manual = await import("./manual.ts");
    berichte = await import("../auswertungen/index.ts");
  }, 60_000);
  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, year_closings, company cascade`;
    // Wirtschaftsjahr 1.7.2025 bis 30.6.2026
    await sql`insert into company (id, name, kontenrahmen, rechtsform, sphaeren, wirtschaftsjahr_beginn, datev_berater_nr, datev_mandant_nr) values (1, 'Test gGmbH', ${rahmen}, 'gmbh', true, 7, '1001', '1')`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values
      ('kost1', '1', 'Ideell', 'ideell', 'test'), ('kost1', '3', 'Betrieb', 'zweckbetrieb', 'test'), ('kost1', '9', 'Sammelposten', 'sammelposten', 'test')`;
  });
  afterAll(async () => {
    await sql?.end();
  });

  async function buche(datum: string, konto: string, cent: number, reverses: string | null = null) {
    return sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date,description,source_type,source_id,kontenrahmen,reverses_id)
        values (${datum},'Verwaltungskosten','document',gen_random_uuid(),${rahmen},${reverses}) returning id`;
      const [l] = await tx`insert into journal_lines (entry_id,account,debit,credit,kost1,kost2) values
        (${e!.id},${konto},${Math.max(cent, 0)},${Math.max(-cent, 0)},'9','P1') returning id`;
      await tx`insert into journal_lines (entry_id,account,debit,credit) values
        (${e!.id},${verbindlichkeiten},${Math.max(-cent, 0)},${Math.max(cent, 0)})`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
      return { entry: e!.id as string, id: l!.id as string };
    });
  }
  const umlagen = (id: string) => sql`select id, date::text as date from journal_entries where source_id=${id} and reverses_id is null order by created_at`;

  it("bucht im laufenden Wirtschaftsjahr am heutigen Tag, nicht am Jahresende", async () => {
    const { id } = await buche("2025-11-02", aufwand, 20000);
    await expect(umlage.bucheUmlage("test", { ids: [id], datum: "2026-06-30", ziele }, "2026-03-15")).rejects.toThrow(/Buchungsdatum/);
    await umlage.bucheUmlage("test", { ids: [id], datum: "2026-03-15", ziele }, "2026-03-15");
    expect((await umlagen(id)).map((e) => e.date)).toEqual(["2026-03-15"]);
  });

  it("bucht in einem früheren offenen Jahr am letzten Tag des Wirtschaftsjahrs, an keinem anderen", async () => {
    const { id } = await buche("2025-11-02", aufwand, 20000);
    for (const datum of ["2026-06-29", "2026-08-10"]) await expect(umlage.bucheUmlage("test", { ids: [id], datum, ziele }, "2026-08-10")).rejects.toThrow();
    await umlage.bucheUmlage("test", { ids: [id], datum: "2026-06-30", ziele }, "2026-08-10");
    expect((await umlagen(id)).map((e) => e.date)).toEqual(["2026-06-30"]);
  });

  it("nimmt keine Kosten eines anderen Wirtschaftsjahrs und keine künftigen", async () => {
    const alt = await buche("2025-06-30", aufwand, 20000);
    const kuenftig = await buche("2026-05-01", aufwand, 20000);
    for (const { id } of [alt, kuenftig])
      await expect(umlage.bucheUmlage("test", { ids: [id], datum: "2026-03-15", ziele }, "2026-03-15")).rejects.toThrow(/verfügbar/);
  });

  it("bietet Erträge des Sammelpostens nicht an", async () => {
    const { id } = await buche("2025-11-02", ertrag, -20000);
    expect((await umlage.umlageAuswahl([id], "2026-06-30"))?.kosten).toEqual([]);
  });

  it("bietet weder die stornierte Zeile noch ihre Gegenbuchung an", async () => {
    const a = await buche("2025-11-02", aufwand, 20000);
    const b = await buche("2025-11-03", aufwand, -20000, a.entry);
    expect((await umlage.umlageAuswahl([a.id, b.id], "2026-06-30"))?.kosten).toEqual([]);
  });

  it("storniert mit KOST1 und KOST2 und lässt danach genau eine neue Umlage zu", async () => {
    const { id } = await buche("2025-11-02", aufwand, 20000);
    const daten = { ids: [id], datum: "2026-06-30", ziele };
    await umlage.bucheUmlage("test", daten, "2026-08-10");
    const [erste] = await umlagen(id);
    const storno = await manual.reverseManualEntry("test", erste!.id);
    const zeilen = await sql`select account, debit::int, credit::int, kost1, kost2 from journal_lines where entry_id=${storno} order by kost1`;
    expect(zeilen.map((z) => [z.account, z.debit, z.credit, z.kost1, z.kost2])).toEqual([
      [aufwand, 0, 14000, "1", "P1"],
      [aufwand, 0, 6000, "3", "P1"],
      [aufwand, 20000, 0, "9", "P1"],
    ]);
    await umlage.bucheUmlage("test", { ...daten, ziele: [{ code: "3", punkte: 10000 }] }, "2026-08-10");
    await expect(umlage.bucheUmlage("test", daten, "2026-08-10")).rejects.toThrow(/verfügbar/);
    const bericht = await berichte.sphaerenBericht({ von: "2025-07-01", bis: "2026-06-30", seite: 1 });
    expect(Object.fromEntries(bericht!.gruppen.map((g) => [g.gruppe, g.aufwand]))).toMatchObject({ ideell: 0, zweckbetrieb: 20000, sammelposten: 0 });
  });

  it("bietet für einen gesperrten Buchungstag keine Umlage an", async () => {
    const { id } = await buche("2025-11-02", aufwand, 20000);
    expect((await umlage.umlageAuswahl([id], "2026-06-30"))?.kosten).toHaveLength(1);
    await buche("2024-11-02", aufwand, 100);
    // Eröffnung nach dem Tag sperrt ihn wie ein Abschluss
    await sql.begin(async (tx) => {
      const [e] =
        await tx`insert into journal_entries (date,description,source_type,source_id,kontenrahmen) values ('2026-07-01','Eröffnung','eroeffnung',gen_random_uuid(),${rahmen}) returning id`;
      await tx`insert into journal_lines (entry_id,account,debit,credit) values (${e!.id},${verbindlichkeiten},0,100),(${e!.id},'9000',100,0)`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
    });
    expect(await umlage.umlageAuswahl([id], "2026-06-30")).toBeNull();
  });

  it("DATEV-Export: Umlage und Storno gleichen das Verrechnungskonto aus, je KOST1 stimmt der Aufwand", async () => {
    const { id } = await buche("2025-11-02", aufwand, 20000);
    await umlage.bucheUmlage("test", { ids: [id], datum: "2026-06-30", ziele }, "2026-08-10");
    const lies = async () => {
      const { bytes } = await berichte.datevExport(2026, new Date("2026-08-10T10:00:00Z"));
      const felder = new TextDecoder("windows-1252")
        .decode(bytes)
        .trim()
        .split("\r\n")
        .slice(2)
        .map((z) => z.split(";").map((f) => f.replaceAll('"', "")));
      const saldo = new Map<string, number>();
      for (const f of felder) {
        const cent = Math.round(Number(f[0]!.replace(",", ".")) * 100) * (f[1] === "S" ? 1 : -1);
        for (const [konto, betrag] of [
          [f[6]!, cent],
          [f[7]!, -cent],
        ] as const) {
          const k = konto === aufwand ? `${konto}/${f[36]}/${f[37]}` : konto;
          saldo.set(k, (saldo.get(k) ?? 0) + betrag);
        }
      }
      return Object.fromEntries(saldo);
    };
    expect(await lies()).toEqual({ [verbindlichkeiten]: -20000, [zwischen]: 0, [`${aufwand}/9/P1`]: 0, [`${aufwand}/1/P1`]: 14000, [`${aufwand}/3/P1`]: 6000 });
    const [u] = await umlagen(id);
    await manual.reverseManualEntry("test", u!.id);
    expect(await lies()).toEqual({ [verbindlichkeiten]: -20000, [zwischen]: 0, [`${aufwand}/9/P1`]: 20000, [`${aufwand}/1/P1`]: 0, [`${aufwand}/3/P1`]: 0 });
  });
});
