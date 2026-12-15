import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Abnahmebeispiel aus dem Datenentwurf in #497 mit den Testfällen aus der Praxis dort, übertragen auf SKR03: Eine
 * gemeinsame Versicherungsrechnung über 100 € ohne Umsatzsteuer betrifft mit 60 € den ideellen Bereich (KOST1 1) und mit
 * 40 € den Zweckbetrieb (KOST1 3), beide auf demselben Aufwandskonto. Zahlung und Bargeldabhebung über Geldtransit ändern
 * die Beträge nicht, nach dem Vollstorno stehen beide Sphären bei 0 €, und der Sammelposten 9_NEU bleibt von leerem KOST1
 * unterscheidbar.
 */
describe.skipIf(!testDatabaseUrl)("Sphärenbericht (Postgres, #497)", () => {
  let sql: postgres.Sql;
  let bericht: typeof import("./sphaeren-bericht.ts").sphaerenBericht;
  const jahr = { von: "2026-01-01", bis: "2026-12-31", seite: 1 };

  beforeAll(async () => {
    sql = await setupTestDb();
    bericht = (await import("./sphaeren-bericht.ts")).sphaerenBericht;
    await leeren(sql)`truncate journal_lines, journal_entries, cost_centers, company cascade`;
    await sql`insert into company (id, name, kontenrahmen, rechtsform, sphaeren) values (1, 'Musikfreunde gGmbH', 'SKR03', 'gmbh', true)`;
    await sql`insert into cost_centers (dimension, code, name, sphaere, created_by) values
      ('kost1', '1', 'Ideeller Bereich', 'ideell', 'test'), ('kost1', '2', 'Vermögensverwaltung', 'vermoegensverwaltung', 'test'),
      ('kost1', '3', 'Auftritte', 'zweckbetrieb', 'test'), ('kost1', '31', 'Musikunterricht', 'zweckbetrieb', 'test'),
      ('kost1', '4', 'Sponsoring', 'wirtschaftlich', 'test'), ('kost1', '9', 'Altbestand 9', null, 'test'), ('kost1', '9_NEU', 'Sammelposten', 'sammelposten', 'test'),
      ('kost1', 'ALT', 'Ohne Sphäre', null, 'test')`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function buchen(datum: string, text: string, zeilen: readonly { konto: string; saldo: number; kost?: string }[]) {
    return sql.begin(async (tx) => {
      const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${datum}, ${text}, 'manuell', gen_random_uuid(), 'SKR03') returning id`;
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
    if (!daten) throw new Error("Sphärenbericht fehlt");
    return daten;
  }

  const gruppe = async (name: string) => (await aktiv(jahr)).gruppen.find((g) => g.gruppe === name);

  it("liefert bei ausgeschalteten Sphären auch zu einer gespeicherten Adresse keinen Bericht", async () => {
    await sql`update company set sphaeren = false`;
    try {
      expect(await bericht({ ...jahr, gruppe: "ideell" })).toBeNull();
    } finally {
      await sql`update company set sphaeren = true`;
    }
  });

  it("teilt eine Rechnung auf zwei Sphären; Zahlung und Geldtransit ändern nichts, das Vollstorno setzt beide auf 0 €", async () => {
    const rechnung = [
      { konto: "4360", saldo: 6_000, kost: "1" },
      { konto: "4360", saldo: 4_000, kost: "3" },
      { konto: "1600", saldo: -10_000 },
    ];
    const beleg = await buchen("2026-04-01", "Versicherung", rechnung);
    await buchen("2026-04-05", "Zahlung Versicherung", [
      { konto: "1600", saldo: 10_000 },
      { konto: "1200", saldo: -10_000 },
    ]);
    await buchen("2026-04-06", "Bargeldabhebung", [
      { konto: "1360", saldo: 4_000 },
      { konto: "1200", saldo: -4_000 },
    ]);
    await buchen("2026-04-06", "Zugang Barkasse", [
      { konto: "1000", saldo: 4_000 },
      { konto: "1360", saldo: -4_000 },
    ]);
    expect(await gruppe("ideell")).toMatchObject({ name: "Ideeller Bereich", ertrag: 0, aufwand: 6_000, ergebnis: -6_000 });
    expect(await gruppe("zweckbetrieb")).toMatchObject({ name: "Zweckbetrieb", aufwand: 4_000, ergebnis: -4_000 });
    expect(await gruppe("ohneZuordnung")).toMatchObject({ ertrag: 0, aufwand: 0 });

    const ideell = await aktiv({ ...jahr, gruppe: "ideell" });
    expect(ideell.buchungen).toEqual([
      { id: expect.any(String), buchungId: beleg, datum: "2026-04-01", text: "Versicherung", konto: "4360", kost1: "1", art: "aufwand", betrag: 6_000 },
    ]);

    const storno = await buchen(
      "2026-04-10",
      "Storno Versicherung",
      rechnung.map((z) => ({ ...z, saldo: -z.saldo })),
    );
    expect(await gruppe("ideell")).toMatchObject({ aufwand: 0, ergebnis: 0 });
    expect(await gruppe("zweckbetrieb")).toMatchObject({ aufwand: 0, ergebnis: 0 });
    const zweckbetrieb = await aktiv({ ...jahr, gruppe: "zweckbetrieb" });
    expect(zweckbetrieb.buchungen.map((b) => [b.buchungId, b.kost1, b.betrag])).toEqual([
      [storno, "3", -4_000],
      [beleg, "3", 4_000],
    ]);
  });

  it("hält den Sammelposten 9_NEU von der alten 9 und leerem KOST1 getrennt und ergibt zusammen das Ergebnis der GuV", async () => {
    await buchen("2026-05-01", "Zinsen", [
      { konto: "1200", saldo: 1_000 },
      { konto: "2650", saldo: -1_000, kost: "2" },
    ]);
    await buchen("2026-05-01", "Sponsoring", [
      { konto: "1200", saldo: 40_000 },
      { konto: "8400", saldo: -40_000, kost: "4" },
    ]);
    await buchen("2026-05-01", "Kostenbeteiligung Musikunterricht", [
      { konto: "1200", saldo: 10_000 },
      { konto: "8400", saldo: -10_000, kost: "31" },
    ]);
    await buchen("2026-05-02", "Spende", [
      { konto: "1200", saldo: 20_000 },
      { konto: "8400", saldo: -20_000, kost: "9_NEU" },
    ]);
    await buchen("2026-05-03", "Kontoführung", [
      { konto: "4970", saldo: 1_500 },
      { konto: "1200", saldo: -1_500 },
    ]);
    await buchen("2026-05-04", "Altbestand", [
      { konto: "4530", saldo: 700, kost: "9" },
      { konto: "1200", saldo: -700 },
    ]);
    const { gruppen, gesamt } = await aktiv(jahr);
    expect(gruppen.find((g) => g.gruppe === "vermoegensverwaltung")).toMatchObject({ ertrag: 1_000, aufwand: 0 });
    expect(gruppen.find((g) => g.gruppe === "zweckbetrieb")).toMatchObject({ ertrag: 10_000, aufwand: 0 });
    expect(gruppen.find((g) => g.gruppe === "wirtschaftlich")).toMatchObject({ ertrag: 40_000, aufwand: 0 });
    expect(gruppen.find((g) => g.gruppe === "sammelposten")).toMatchObject({ name: "Sammelposten", ertrag: 20_000, aufwand: 0 });
    expect(gruppen.find((g) => g.gruppe === "ohneZuordnung")).toMatchObject({ ertrag: 0, aufwand: 1_500 });
    expect(gruppen.find((g) => g.gruppe === "ohneSphaere")).toMatchObject({ name: "KOST1 ohne Sphäre", aufwand: 700 });
    expect(gesamt).toEqual({ ertrag: 71_000, aufwand: 2_200, ergebnis: 68_800 });

    const { jahresabschluss } = await import("../jahresabschluss/index.ts");
    const abschluss = await jahresabschluss(2026, "2027-02-01");
    expect(abschluss.kapitalgesellschaft && abschluss.report.jahresergebnis).toBe(gesamt.ergebnis);

    const ohne = await aktiv({ ...jahr, gruppe: "ohneZuordnung" });
    expect(ohne.buchungen.map((b) => [b.text, b.konto, b.kost1, b.betrag])).toEqual([["Kontoführung", "4970", null, 1_500]]);
  });

  it("zeigt Kennungen ohne Sphäre nur, wenn sie im Zeitraum gebucht sind", async () => {
    const { gruppen } = await aktiv({ ...jahr, von: "2026-04-01", bis: "2026-04-30" });
    expect(gruppen.map((g) => g.gruppe)).toEqual(["ideell", "vermoegensverwaltung", "zweckbetrieb", "wirtschaftlich", "sammelposten", "ohneZuordnung"]);
  });
});
