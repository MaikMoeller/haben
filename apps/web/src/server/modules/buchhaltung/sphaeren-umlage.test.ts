import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Sammelposten umlegen (#3680)", () => {
  let sql: postgres.Sql;
  let umlage: typeof import("./sphaeren-umlage.ts");
  let berichte: typeof import("../auswertungen/index.ts");
  const datum = "2026-06-30";
  const ziele = [
    { code: "IDE", punkte: 7000 },
    { code: "3", punkte: 3000 },
  ];
  beforeAll(async () => {
    sql = await setupTestDb();
    umlage = await import("./sphaeren-umlage.ts");
    berichte = await import("../auswertungen/index.ts");
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, rechtsform, sphaeren, wirtschaftsjahr_beginn) values (1, 'Test gGmbH', 'SKR03', 'gmbh', true, 7)`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values
      ('kost1', 'IDE', 'Ideell', 'ideell', 'test'), ('kost1', '3', 'Betrieb', 'zweckbetrieb', 'test'),
      ('kost1', '9', 'Altbestand', null, 'test'), ('kost1', 'POOL', 'Sammelposten', 'sammelposten', 'test')`;
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function kosten(code = "POOL", cent = 20000) {
    return sql.begin(async (tx) => {
      const [e] =
        await tx`insert into journal_entries (date,description,source_type,source_id,kontenrahmen) values ('2025-11-02','Verwaltungskosten','document',gen_random_uuid(),'SKR03') returning id`;
      const [l] = await tx`insert into journal_lines (entry_id,account,debit,credit,kost1,kost2) values
       (${e!.id},'4900',${Math.max(cent, 0)},${Math.max(-cent, 0)},${code},'P1'),(${e!.id},'1600',${Math.max(-cent, 0)},${Math.max(cent, 0)},null,null) returning id`;
      await tx`update journal_entries set locked_at=now() where id=${e!.id}`;
      return l!.id as string;
    });
  }

  it("verteilt am Ende des Wirtschaftsjahrs, auch bei paralleler Bestätigung nur einmal, und storniert je KOST", async () => {
    const { sphaerenBericht } = berichte;
    const { reverseManualEntry } = await import("./manual.ts");
    const id = await kosten();
    const bericht = () => sphaerenBericht({ von: "2025-07-01", bis: datum, seite: 1 });
    const vorher = await bericht();
    const buchen = () => umlage.bucheUmlage("test", { ids: [id], datum, ziele }, datum);
    const ergebnisse = await Promise.allSettled([buchen(), buchen()]);
    expect(ergebnisse.filter((e) => e.status === "fulfilled")).toHaveLength(1);
    const [buchung] = await sql`select id,date from journal_entries where source_id=${id}`;
    expect(buchung!.date).toBe(datum);
    const nachher = await bericht();
    expect(nachher!.gesamt).toEqual(vorher!.gesamt);
    expect(nachher!.gruppen.map((g) => g.aufwand)).toEqual([14000, 0, 6000, 0, 0, 0]);
    const zeilen = await sql`select account,kost2 from journal_lines where entry_id=${buchung!.id}`;
    expect(zeilen).toHaveLength(3);
    expect(zeilen.every((z) => z.account === "4900" && z.kost2 === "P1")).toBe(true);
    await reverseManualEntry("test", buchung!.id);
    expect(await bericht()).toEqual(vorher);
    expect((await umlage.umlageAuswahl([id], datum))?.kosten).toHaveLength(1);
  });

  it("weist falsche Kennungen, Zeitraum und Schlüssel ab, auch im Stapel ohne Teilbuchung", async () => {
    const id = await kosten();
    const alt = await kosten("9");
    const daten = { ids: [id], datum, ziele };
    for (const aenderung of [
      { ids: [id, alt] },
      { ids: [id, id] },
      { datum: "2025-12-31" },
      { ziele: ziele.slice(1) },
      { ziele: [{ code: "POOL", punkte: 10000 }] },
    ]) {
      await expect(umlage.bucheUmlage("test", { ...daten, ...aenderung }, datum)).rejects.toThrow();
    }
    expect(await sql`select id from journal_entries where source_id=${id}`).toHaveLength(0);
  });

  it("rundet je Ausgangszeile und lässt nach dem Buchen nur offene Kosten zur Wahl", async () => {
    const ids = [await kosten("POOL", 1), await kosten("POOL", 3)];
    await umlage.bucheUmlage("test", { ids, datum, ziele }, datum);
    const zeilen =
      await sql`select kost1, sum(debit-credit)::int as saldo from journal_lines l join journal_entries e on e.id=l.entry_id where e.source_id in ${sql(ids)} group by kost1 order by kost1`;
    expect(zeilen.map((z) => [z.kost1, z.saldo])).toEqual([
      ["3", 1],
      ["IDE", 3],
      ["POOL", -4],
    ]);
    expect((await umlage.umlageAuswahl(ids, datum))?.kosten).toHaveLength(0);
  });

  it("legt eine Gutschrift mit um und bietet die Umbuchung selbst nicht wieder an", async () => {
    const id = await kosten("POOL", -2000);
    await umlage.bucheUmlage("test", { ids: [id], datum, ziele }, datum);
    const zeilen =
      await sql`select l.id,kost1,debit,credit from journal_lines l join journal_entries e on e.id=l.entry_id where e.source_id=${id} order by kost1`;
    expect(zeilen.map((z) => [z.kost1, z.debit, z.credit])).toEqual([
      ["3", 0, 600],
      ["IDE", 0, 1400],
      ["POOL", 2000, 0],
    ]);
    expect(
      (
        await umlage.umlageAuswahl(
          zeilen.map((z) => z.id),
          datum,
        )
      )?.kosten,
    ).toHaveLength(0);
  });

  it("prüft Schalter und archivierte Ziele beim Buchen erneut", async () => {
    const ids = [await kosten()];
    const buchen = () => umlage.bucheUmlage("test", { ids, datum, ziele }, datum);
    try {
      await sql`update company set sphaeren=false`;
      await expect(buchen()).rejects.toThrow(/verfügbar/);
      await sql`update company set sphaeren=true`;
      await sql`update cost_centers set archived_at=now() where code='IDE'`;
      await expect(buchen()).rejects.toThrow(/verfügbar/);
    } finally {
      await sql`update company set sphaeren=true`;
      await sql`update cost_centers set archived_at=null where code='IDE'`;
    }
  });
});
