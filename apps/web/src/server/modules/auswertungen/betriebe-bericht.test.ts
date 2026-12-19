import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Bericht je Betrieb (#484, Stufe 1): ein Einzelunternehmer mit zwei Betrieben, KOST1 mit und ohne Betrieb und Zeilen ohne KOST1,
 * je in SKR03 und SKR04. Das erwartete Gesamt kommt aus den Beträgen der Testbuchungen, nicht aus einer anderen Auswertung.
 */
const RAHMEN = {
  SKR03: { erloes: "8400", aufwand: "4930", gebuehr: "4970", bank: "1200", forderung: "1400" },
  SKR04: { erloes: "4400", aufwand: "6815", gebuehr: "6855", bank: "1800", forderung: "1200" },
} as const;

describe.skipIf(!testDatabaseUrl).each(["SKR03", "SKR04"] as const)("Bericht je Betrieb (Postgres, #484, %s)", (rahmen) => {
  const k = RAHMEN[rahmen];
  let sql: postgres.Sql;
  let bericht: typeof import("./betriebe-bericht.ts").betriebeBericht;
  let pv: string;
  let lehre: string;
  const jahr = { von: "2026-01-01", bis: "2026-12-31", seite: 1 };

  beforeAll(async () => {
    sql = await setupTestDb();
    bericht = (await import("./betriebe-bericht.ts")).betriebeBericht;
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, betriebe, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, rechtsform, mehrere_betriebe, versteuerung) values (1, 'Max Muster', ${rahmen}, 'einzelunternehmen', true, ${rahmen === "SKR03" ? "ist" : "soll"})`;
    const eingefuegt = async (name: string, einkunftsart: string, isFallback: boolean) =>
      (
        await sql<
          { id: string }[]
        >`insert into betriebe (name, einkunftsart, is_fallback, created_by) values (${name}, ${einkunftsart}, ${isFallback}, 'test') returning id`
      )[0]!.id;
    pv = await eingefuegt("Photovoltaik", "gewerbe", true);
    lehre = await eingefuegt("Lehrtätigkeit", "selbstaendig", false);
    await sql`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values
      ('kost1', 'PV_DACH1', 'Dach 1', ${pv}, 'test'), ('kost1', 'PV_DACH2', 'Dach 2', ${pv}, 'test'),
      ('kost1', 'LEHRE', 'Lehre', ${lehre}, 'test'), ('kost1', 'ALT', 'Altbestand', null, 'test')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function buchen(datum: string, text: string, zeilen: readonly { konto: string; saldo: number; kost?: string }[]) {
    return sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${datum}, ${text}, 'manuell', gen_random_uuid(), ${rahmen}) returning id`;
      for (const z of zeilen) {
        await tx`insert into journal_lines (entry_id, account, debit, credit, kost1) values
          (${e!.id}, ${z.konto}, ${Math.max(z.saldo, 0)}, ${Math.max(-z.saldo, 0)}, ${z.kost ?? null})`;
      }
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
      return e!.id;
    });
  }

  async function aktiv(zeitraum: Parameters<typeof bericht>[0]) {
    const daten = await bericht(zeitraum);
    if (!daten) throw new Error("Bericht fehlt");
    return daten;
  }

  const gruppe = async (id: string, zeitraum = jahr) => (await aktiv(zeitraum)).gruppen.find((g) => g.gruppe === id);

  it("liefert bei ausgeschalteten Betrieben und in anderen Rechtsformen auch zu einer gespeicherten Adresse keinen Bericht", async () => {
    await sql`update company set mehrere_betriebe = false`;
    expect(await bericht({ ...jahr, gruppe: pv })).toBeNull();
    await sql`update company set mehrere_betriebe = true, rechtsform = 'gbr'`;
    expect(await bericht(jahr)).toBeNull();
    await sql`update company set rechtsform = 'ek'`;
    expect(await bericht(jahr)).not.toBeNull();
    await sql`update company set rechtsform = 'einzelunternehmen'`;
  });

  it("rechnet Ertrag und Aufwand je Betrieb, mehrere Kennungen zusammen, und lässt Zahlung und Geldtransit aus", async () => {
    await buchen("2026-03-01", "Einspeisung Dach 1", [
      { konto: k.forderung, saldo: 50_000 },
      { konto: k.erloes, saldo: -50_000, kost: "PV_DACH1" },
    ]);
    await buchen("2026-03-02", "Zahlung Einspeisung", [
      { konto: k.bank, saldo: 50_000 },
      { konto: k.forderung, saldo: -50_000 },
    ]);
    await buchen("2026-03-05", "Einspeisung Dach 2", [
      { konto: k.bank, saldo: 30_000 },
      { konto: k.erloes, saldo: -30_000, kost: "PV_DACH2" },
    ]);
    await buchen("2026-03-10", "Wartung Dach 2", [
      { konto: k.aufwand, saldo: 5_000, kost: "PV_DACH2" },
      { konto: k.bank, saldo: -5_000 },
    ]);
    await buchen("2026-04-01", "Kurs", [
      { konto: k.bank, saldo: 20_000 },
      { konto: k.erloes, saldo: -20_000, kost: "LEHRE" },
    ]);
    expect(await gruppe(pv)).toMatchObject({ name: "Photovoltaik", isFallback: true, ertrag: 80_000, aufwand: 5_000, ergebnis: 75_000 });
    expect(await gruppe(lehre)).toMatchObject({ name: "Lehrtätigkeit", isFallback: false, ertrag: 20_000, aufwand: 0, ergebnis: 20_000 });
  });

  it("weist KOST1 ohne Betrieb und Zeilen ohne KOST1 getrennt aus; alle Gruppen ergeben das Gesamt", async () => {
    await buchen("2026-05-01", "Kontoführung", [
      { konto: k.gebuehr, saldo: 1_500 },
      { konto: k.bank, saldo: -1_500 },
    ]);
    await buchen("2026-05-02", "Altbestand", [
      { konto: k.aufwand, saldo: 700, kost: "ALT" },
      { konto: k.bank, saldo: -700 },
    ]);
    const { gruppen, gesamt } = await aktiv(jahr);
    expect(gruppen.map((g) => g.name)).toEqual(["Photovoltaik", "Lehrtätigkeit", "KOST1 ohne Betrieb", "Ohne KOST1"]);
    expect(gruppen.at(-1)).toMatchObject({ gruppe: "ohneKost1", hinweis: "Gehört zu Photovoltaik", ertrag: 0, aufwand: 1_500 });
    expect(gruppen.find((g) => g.gruppe === "ohneBetrieb")).toMatchObject({ ertrag: 0, aufwand: 700 });
    // Erwartet aus den Beträgen oben: Erträge 50.000 + 30.000 + 20.000; Aufwand 5.000 + 1.500 + 700
    expect(gesamt).toEqual({ ertrag: 100_000, aufwand: 7_200, ergebnis: 92_800 });
    for (const feld of ["ertrag", "aufwand", "ergebnis"] as const) expect(gruppen.reduce((summe, g) => summe + g[feld], 0)).toBe(gesamt[feld]);
  });

  it("zeigt KOST1 ohne Betrieb nur, wenn sie im Zeitraum gebucht ist, und rechnet einen Monat getrennt vom Jahr", async () => {
    const maerz = { ...jahr, von: "2026-03-01", bis: "2026-03-31" };
    const { gruppen, gesamt } = await aktiv(maerz);
    expect(gruppen.map((g) => g.gruppe)).toEqual([pv, lehre, "ohneKost1"]);
    expect(await gruppe(pv, maerz)).toMatchObject({ ertrag: 80_000, aufwand: 5_000 });
    expect(await gruppe(lehre, maerz)).toMatchObject({ ertrag: 0 });
    expect(gesamt).toEqual({ ertrag: 80_000, aufwand: 5_000, ergebnis: 75_000 });
  });

  it("führt von der Gruppe zu den Buchungszeilen, neueste zuerst, und blättert", async () => {
    const dach = await aktiv({ ...jahr, gruppe: pv });
    expect(dach.buchungen.map((b) => [b.text, b.kost1, b.art, b.betrag])).toEqual([
      ["Wartung Dach 2", "PV_DACH2", "aufwand", 5_000],
      ["Einspeisung Dach 2", "PV_DACH2", "ertrag", 30_000],
      ["Einspeisung Dach 1", "PV_DACH1", "ertrag", 50_000],
    ]);
    const ohne = await aktiv({ ...jahr, gruppe: "ohneKost1" });
    expect(ohne.buchungen.map((b) => [b.text, b.konto, b.kost1, b.betrag])).toEqual([["Kontoführung", k.gebuehr, null, 1_500]]);
    for (let i = 0; i < 52; i++) {
      await buchen("2026-06-01", `Porto ${i}`, [
        { konto: k.aufwand, saldo: 1, kost: "LEHRE" },
        { konto: k.bank, saldo: -1 },
      ]);
    }
    const erste = await aktiv({ ...jahr, gruppe: lehre });
    expect(erste.buchungen).toHaveLength(50);
    expect(erste.weitere).toBe(true);
    const zweite = await aktiv({ ...jahr, gruppe: lehre, seite: 2 });
    expect(zweite.buchungen).toHaveLength(3);
    expect(zweite.weitere).toBe(false);
  });
});
