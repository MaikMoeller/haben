import { WIRTSCHAFTSJAHR_KALENDERJAHR, bwaZeitraum, type ZeitraumArt } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Gemietete und geleaste Fahrzeuge (#3085) in BWA, EÜR und den Sperren für offene Buchungen, vor und nach dem Buchen.
 * Elektro ab März 2026, Bruttolistenpreis 80.000 €: 0,25 % = 200 € Entnahme je Monat, Umsatzsteuer 19 % auf 640 € = 121,60 €.
 */

describe.skipIf(!testDatabaseUrl)("Gemietete und geleaste Fahrzeuge in den Auswertungen (Postgres)", () => {
  let vehicles: typeof import("./leased-vehicles.ts");
  let assets: typeof import("./assets.ts");
  let manual: typeof import("./manual.ts");
  let euer: typeof import("../auswertungen/euer-quelle.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let bwa: typeof import("../auswertungen/bwa.ts");
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    vehicles = await import("./leased-vehicles.ts");
    assets = await import("./assets.ts");
    manual = await import("./manual.ts");
    euer = await import("../auswertungen/euer-quelle.ts");
    reports = await import("../auswertungen/reports.ts");
    bwa = await import("../auswertungen/bwa.ts");
    db = await import("../../db/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(versteuerung: "ist" | "soll", kontenrahmen: "SKR03" | "SKR04") {
    await leeren(sql)`truncate leased_vehicle_years, leased_vehicles, asset_depreciations, assets, journal_lines, journal_entries, documents,
      vat_returns, year_closings, company, seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform)
      values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', 'einzelunternehmen')`;
  }

  const leasingwagen = {
    name: "Leasingwagen",
    listPrice: 8_000_000,
    drive: "elektro" as const,
    rate: 25 as const,
    vat: true,
    leaseStart: "2026-03-01",
    openingDate: null,
    leaseEnd: null,
    note: "",
  };

  const wert = async (key: string, art: Exclude<ZeitraumArt, "frei">, monat?: number) =>
    (await bwa.bwaBericht(bwaZeitraum(art, 2026, monat, WIRTSCHAFTSJAHR_KALENDERJAHR), "vorperiode")).zeilen.find((z) => z.key === key)!.betrag;

  it("BWA: Privatnutzung je Monat und Jahr gleich EÜR, vor und nach dem Buchen, im Drilldown mit dem Fahrzeug (SKR03, Ist)", async () => {
    await reset("ist", "SKR03");
    const fahrzeug = await vehicles.createLeasedVehicle(actor, leasingwagen);
    const pruefen = async (wann: string) => {
      expect.soft(await wert("sonstigeErloese", "monat", 3), wann).toBe(20_000);
      expect.soft(await wert("sonstigeErloese", "monat", 2), wann).toBe(0);
      expect.soft(await wert("gewinnEuer", "jahr"), wann).toBe((await reports.euerForYear(2026)).gewinn);
    };
    await pruefen("vor dem Buchen");
    const vorgaenge = (await bwa.bwaZeileDetails(bwaZeitraum("monat", 2026, 3, WIRTSCHAFTSJAHR_KALENDERJAHR), "sonstigeErloese")).flatMap((g) => g.vorgaenge);
    expect(vorgaenge.map((v) => ({ betrag: v.betrag, text: v.text, anlage: v.anlage }))).toEqual([
      { betrag: 20_000, text: "Leasingwagen · noch nicht gebucht", anlage: { id: fahrzeug.id, name: "Leasingwagen", ausPlan: true, fahrzeug: true } },
    ]);
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    await pruefen("nach dem Buchen");
  }, 60_000);

  it("EÜR behält von Hand gebuchte Privatnutzung, auch solange das Fahrzeug offen ist (SKR04, Ist)", async () => {
    await reset("ist", "SKR04");
    // Januar bis Juni je 300 € von Hand (2100 an 4639), ab Juli das Fahrzeug: 6 × 300 € + 6 × 200 € = 3.000 €
    for (const tag of ["01-31", "02-28", "03-31", "04-30", "05-31", "06-30"])
      await manual.createManualEntry(
        actor,
        {
          date: `2026-${tag}`,
          description: "Privatnutzung Leasingwagen",
          lines: [
            { account: "2100", debit: 30_000, credit: 0 },
            { account: "4639", debit: 0, credit: 30_000 },
          ],
        },
        "2026-12-14",
      );
    const privateKfz = async () => (await euer.euerAusDemJournal(2026, db.db)).einnahmen.find((z) => z.key === "privateKfz")?.amount ?? 0;
    expect(await privateKfz(), "nur von Hand").toBe(180_000);
    await vehicles.createLeasedVehicle(actor, { ...leasingwagen, leaseStart: "2026-07-01" });
    expect.soft(await privateKfz(), "vor dem Buchen").toBe(300_000);
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    expect.soft(await privateKfz(), "nach dem Buchen").toBe(300_000);
  }, 60_000);

  it("offene Privatnutzung sperrt Jahresabschluss, Wechsel der Einstellungen, Bilanzbeginn, Anlage EÜR und Gewinn für die Einkommensteuer (SKR04)", async () => {
    await reset("ist", "SKR04");
    await vehicles.createLeasedVehicle(actor, leasingwagen);
    const today = "2027-02-10";

    const { settingsLocks } = await import("../auswertungen/settings-guard.ts");
    expect((await settingsLocks("2027-01-15")).kontenrahmen).toContain("Privatnutzung für ein Fahrzeug");

    const { loadCompany } = await import("../stammdaten/index.ts");
    const { einstiegHindernisse } = await import("../gewinnermittlung/pruefung.ts");
    expect(await einstiegHindernisse(db.db, await loadCompany(), { year: 2027, kind: "wechsel" }, today)).toContain(
      "Für ein Fahrzeug ist die AfA bzw. Privatnutzung des Vorjahres noch nicht gebucht.",
    );

    const annual = await import("../jahreserklaerung/annual.ts");
    const { euerIssues } = await import("../jahreserklaerung/euer-hinweise.ts");
    const { estGewinnIssues } = await import("../jahreserklaerung/est-gewinn.ts");
    const jahr = await annual.euerYear(2026);
    expect(jahr.pendingVehicles).toBe(1);
    expect(euerIssues(jahr).map((i) => i.text)).toContainEqual(
      expect.stringContaining("Für ein Fahrzeug ist die AfA bzw. Privatnutzung des Jahres noch nicht gebucht"),
    );
    expect(estGewinnIssues(await loadCompany(), jahr, 2026, today).map((i) => i.text)).toContain(
      "AfA bzw. Privatnutzung des Jahres ist noch nicht gebucht; der Gewinn wäre falsch.",
    );

    // Bilanzierend, damit der Abschluss nicht an der fehlenden Eröffnung scheitert (Review #3143)
    await sql.begin(async (tx) => {
      await tx`alter table year_closings disable trigger year_closings_append_only`;
      await tx`delete from year_closings`;
      await tx`alter table year_closings enable trigger year_closings_append_only`;
    });
    await sql`delete from leased_vehicles`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const entwurf = await bilanzEntwurf({ year: 2026, kind: "direkt" }, today);
    await bilanzFestschreiben(
      actor,
      { year: 2026, kind: "direkt", stand: entwurf.stand, balances: [{ account: "1800", saldo: 100_000 }], corrections: [], bestaetigt: true },
      today,
    );
    await vehicles.createLeasedVehicle(actor, leasingwagen);
    const abschluss = await import("../jahresabschluss/abschluss.ts");
    await expect(abschluss.closeYear(actor, 2026, today)).rejects.toThrow("Privatnutzung 2026 fehlt für ein Fahrzeug");
  }, 60_000);

  it("EÜR zählt die gebuchte Privatnutzung einmal, wenn danach eine Anlage im Jahr offen ist (SKR03, Soll; Review #3143)", async () => {
    await reset("soll", "SKR03");
    // Verbrenner 45.678 € → 45.600 €, 1 %: 456 € Entnahme, USt 19 % auf 364,80 € = 69,31 € je Monat, März bis August
    await vehicles.createLeasedVehicle(actor, {
      ...leasingwagen,
      name: "Mietwagen",
      listPrice: 4_567_800,
      drive: "verbrenner",
      rate: 100,
      leaseEnd: "2026-08-20",
    });
    expect(await assets.bookDepreciation(actor, 2026, "2026-12-01")).toEqual({ booked: 0, vehicles: 1 });
    const zeile = async (key: string) => (await euer.euerAusDemJournal(2026, db.db)).einnahmen.find((z) => z.key === key)?.amount ?? 0;
    expect(await zeile("privateKfz")).toBe(273_600);
    // Nachgetragen: ein Notebook vom 20.12.2026, dessen AfA 2026 noch offen ist
    await assets.createAsset(actor, {
      name: "Notebook",
      kind: "edv",
      method: "linear",
      acquisitionDate: "2026-12-20",
      cost: 180_000,
      usefulLifeMonths: 36,
      openingDate: "2026-12-20",
      openingBookValue: 180_000,
      disposalDate: null,
      note: "",
      privateUse: null,
    });
    expect((await assets.listAssets(2026)).filter((a) => a.pending)).toHaveLength(1);
    expect(await zeile("privateKfz")).toBe(273_600);
    expect(await zeile("ustEntnahmen")).toBe(41_586);
  }, 60_000);

  it("BWA vor dem Buchen: Monate als Kleinunternehmer ohne Umsatzsteuer, Jahr gleich EÜR (SKR04, Ist; Review #3143)", async () => {
    await reset("ist", "SKR04");
    // Bis Juni Kleinunternehmer, Regelbesteuerung ab 1. Juli 2026; per SQL wie in leased-vehicles.test.ts, damit der Test nicht am Kalender hängt
    await sql`update company set kleinunternehmer = true`;
    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2026-07-01'`;
    // Ab März 200 € je Monat, Umsatzsteuer nur Juli bis Dezember: 10 × 200 € + 6 × 121,60 € = 2.729,60 €
    await vehicles.createLeasedVehicle(actor, leasingwagen);
    expect((await reports.euerForYear(2026)).gewinn).toBe(272_960);
    expect(await wert("umsatzsteuer", "monat", 4)).toBe(0);
    expect(await wert("umsatzsteuer", "monat", 7)).toBe(12_160);
    expect(await wert("gewinnEuer", "jahr")).toBe(272_960);
  }, 60_000);
});
