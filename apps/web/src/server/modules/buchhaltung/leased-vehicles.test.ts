import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Privatnutzung gemieteter und geleaster Fahrzeuge ohne Anlage (#3085): dieselbe Rechnung wie bei einem Firmenwagen im
 * Anlagenverzeichnis (privateUseMonth), Kz 81 je Monat aus dem Nebenbuch, gebucht zum Jahresende mit den Anlagen.
 * Elektro im Geschäftsleasing ab Juli 2025, Bruttolistenpreis 80.000 €: 0,25 % = 200 € Entnahme je Monat, für die
 * Umsatzsteuer 1 % abzüglich 20 % = 640 €, darauf 121,60 € (BMF-Schreiben vom 05.11.2021, Rdnr. 21; UStAE 15.23 Abs. 7).
 */

describe.skipIf(!testDatabaseUrl)("Gemietete und geleaste Fahrzeuge (Postgres)", () => {
  let vehicles: typeof import("./leased-vehicles.ts");
  let assets: typeof import("./assets.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let euer: typeof import("../auswertungen/euer-quelle.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let db: typeof import("../../db/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    vehicles = await import("./leased-vehicles.ts");
    assets = await import("./assets.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
    euer = await import("../auswertungen/euer-quelle.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    db = await import("../../db/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(versteuerung: "ist" | "soll", kontenrahmen: "SKR03" | "SKR04", rechtsform = "einzelunternehmen") {
    await leeren(sql)`truncate leased_vehicle_years, leased_vehicles, asset_depreciations, assets, journal_lines, journal_entries,
      vat_returns, year_closings, company, seals, audit_log, audit_chain cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform)
      values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', ${rechtsform})`;
  }

  const elektro = {
    name: "Leasingwagen",
    listPrice: 8_000_000,
    drive: "elektro" as const,
    rate: 25 as const,
    vat: true,
    leaseStart: "2025-07-15",
    openingDate: null,
    leaseEnd: null,
    note: "",
  };

  const zeile = (zeilen: { key: string; amount: number }[], key: string) => zeilen.find((z) => z.key === key)?.amount ?? 0;

  const salden = async () =>
    Object.fromEntries(
      (
        await sql`select l.account, sum(l.debit - l.credit)::bigint as saldo from journal_lines l
          join journal_entries e on e.id = l.entry_id where e.source_type = 'fahrzeug' group by l.account order by l.account`
      ).map((r) => [r.account as string, Number(r.saldo)]),
    );

  it("SKR04, Ist: Kz 81 je Monat, EÜR vor und nach dem Buchen, Abgleich ohne Abweichung, Siegel ohne Befund", async () => {
    await reset("ist", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);

    expect((await figures.computeVatFigures({ year: 2025, month: 6 })).kz81).toBe(0);
    const juli = await figures.computeVatFigures({ year: 2025, month: 7 });
    expect({ kz81: juli.kz81, tax81: juli.tax81 }).toEqual({ kz81: 64_000, tax81: 12_160 });

    const [vorher] = await vehicles.listLeasedVehicles(2025);
    expect(vorher).toMatchObject({ id: wagen.id, pending: true, privateUseYear: { months: [7, 8, 9, 10, 11, 12], withdrawal: 120_000, vat: 72_960 } });
    const euerVorher = await euer.euerAusDemJournal(2025, db.db);
    expect(zeile(euerVorher.einnahmen, "privateKfz")).toBe(120_000);
    expect(zeile(euerVorher.einnahmen, "ustEntnahmen")).toBe(72_960);
    expect((await abgleich.euerAbgleich(2025)).hinweise).toEqual([
      "Die Privatnutzung 2025 ist für ein Fahrzeug noch nicht gebucht; AfA und Privatnutzung werden danach abgeglichen.",
    ]);

    expect(await assets.bookDepreciation(actor, 2025, "2025-12-15")).toEqual({ booked: 0, vehicles: 1 });

    // Je Monat Privatentnahmen an Kfz-Nutzung und Umsatzsteuer; die Erlöszeile ohne Steuerschlüssel, weil die
    // Bemessungsgrundlage über der Entnahme liegt (privateUsePosting)
    expect(await salden()).toEqual({ "2100": 192_960, "3806": -72_960, "4645": -120_000 });
    expect((await sql`select count(*)::int as n from journal_entries where source_type = 'fahrzeug' and source_id = ${wagen.id}`)[0]!.n).toBe(6);
    expect(await sql`select year, private_use, private_use_vat from leased_vehicle_years where vehicle_id = ${wagen.id}`).toEqual([
      { year: 2025, private_use: 120_000, private_use_vat: 72_960 },
    ]);

    const [nachher] = await vehicles.listLeasedVehicles(2025);
    expect(nachher).toMatchObject({ pending: false, bookedYears: [2025] });
    const euerNachher = await euer.euerAusDemJournal(2025, db.db);
    expect(zeile(euerNachher.einnahmen, "privateKfz")).toBe(120_000);
    expect(zeile(euerNachher.einnahmen, "ustEntnahmen")).toBe(72_960);
    const euerAbgleich = await abgleich.euerAbgleich(2025);
    expect(euerAbgleich.hinweise).toEqual([]);
    expect(abgleich.abweichungen(euerAbgleich.zeilen)).toEqual([]);
    for (const month of [6, 7, 12]) expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2025, month })).zeilen)).toEqual([]);
    // Kz 81 nicht doppelt: die Buchungen zählen nicht noch einmal aus dem Journal
    expect((await figures.computeVatFigures({ year: 2025, month: 7 })).kz81).toBe(64_000);
    expect(await sql`select tabelle, befund from haben_integrity_problems()`).toEqual([]);
  }, 60_000);

  it("SKR03, Soll: Verbrenner mit Leasing bis August, zusammen mit einer Anlage gebucht", async () => {
    await reset("soll", "SKR03");
    // 45.678 € auf volle Hundert abgerundet: 456 € Entnahme, 364,80 € Bemessungsgrundlage, 69,31 € Umsatzsteuer
    await vehicles.createLeasedVehicle(actor, {
      ...elektro,
      name: "Mietwagen",
      listPrice: 4_567_800,
      drive: "verbrenner",
      rate: 100,
      leaseStart: "2026-03-01",
      leaseEnd: "2026-08-20",
    });
    // Übernommenes Notebook mit 600 € AfA in 2026
    await assets.createAsset(actor, {
      name: "Notebook",
      kind: "edv",
      method: "linear",
      acquisitionDate: "2024-01-10",
      cost: 180_000,
      usefulLifeMonths: 36,
      openingDate: "2026-01-01",
      openingBookValue: 60_000,
      disposalDate: null,
      note: "",
      privateUse: null,
    });
    const [wagen] = await vehicles.listLeasedVehicles(2026);
    expect(wagen!.privateUseYear).toMatchObject({ months: [3, 4, 5, 6, 7, 8], withdrawal: 273_600, vatBase: 218_880, vat: 41_586 });
    expect((await figures.computeVatFigures({ year: 2026, month: 9 })).kz81).toBe(0);
    expect((await figures.computeVatFigures({ year: 2026, month: 8 })).kz81).toBe(36_480);

    expect(await assets.bookDepreciation(actor, 2026, "2026-12-01")).toEqual({ booked: 1, vehicles: 1 });
    // Bis zur Bemessungsgrundlage mit Umsatzsteuer (8921 mit USt19), der Rest ohne (8924)
    expect(await salden()).toEqual({ "1776": -41_586, "1800": 315_186, "8921": -218_880, "8924": -54_720 });
    expect(
      (
        await sql`select count(*)::int as n from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_type = 'fahrzeug' and l.account = '8921' and l.tax_code = 'USt19'`
      )[0]!.n,
    ).toBe(6);
    const euerAbgleich = await abgleich.euerAbgleich(2026);
    expect(euerAbgleich.hinweise).toEqual([]);
    expect(abgleich.abweichungen(euerAbgleich.zeilen)).toEqual([]);
    expect(await sql`select tabelle, befund from haben_integrity_problems()`).toEqual([]);
  }, 60_000);

  it("nach dem Buchen: Grundlagen fest, „Leasing bis“ nur in ein ungebuchtes Jahr, Löschen nicht mehr", async () => {
    await reset("ist", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    await assets.bookDepreciation(actor, 2025, "2025-12-15");

    await expect(vehicles.updateLeasedVehicle(actor, wagen.id, { ...elektro, listPrice: 7_000_000 })).rejects.toThrow(/schon gebucht/);
    await expect(vehicles.updateLeasedVehicle(actor, wagen.id, { ...elektro, leaseEnd: "2025-10-31" })).rejects.toThrow(/2025/);
    await expect(vehicles.deleteLeasedVehicle(actor, wagen.id)).rejects.toThrow(/gebucht/);
    // Die Datenbank prüft dasselbe
    await expect(sql`update leased_vehicles set list_price = 7000000 where id = ${wagen.id}`).rejects.toThrow(/gebucht/);
    await expect(sql`update leased_vehicles set lease_end = '2025-10-31' where id = ${wagen.id}`).rejects.toThrow(/gebucht/);
    await expect(sql`delete from leased_vehicles where id = ${wagen.id}`).rejects.toThrow(/gebucht/);
    await expect(sql`update leased_vehicle_years set private_use = 0 where vehicle_id = ${wagen.id}`).rejects.toThrow();

    const geaendert = await vehicles.updateLeasedVehicle(actor, wagen.id, { ...elektro, name: "Leasingwagen alt", leaseEnd: "2026-03-31" });
    expect(geaendert).toMatchObject({ name: "Leasingwagen alt", leaseEnd: "2026-03-31" });
    const [jahr2026] = await vehicles.listLeasedVehicles(2026);
    expect(jahr2026!.privateUseYear).toMatchObject({ months: [1, 2, 3], withdrawal: 60_000 });
    expect(await sql`select tabelle, befund from haben_integrity_problems()`).toEqual([]);

    const [audit] = await sql`select count(*)::int as n from audit_log where table_name = 'leased_vehicles'`;
    expect(audit!.n).toBe(2);
  }, 60_000);

  it("ein Ende, das schon in einem gebuchten Jahr liegt, bleibt auch in der Datenbank (Review #3143)", async () => {
    await reset("ist", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, { ...elektro, leaseEnd: "2025-11-30" });
    await assets.bookDepreciation(actor, 2025, "2025-12-15");
    await expect(sql`update leased_vehicles set lease_end = '2026-03-31' where id = ${wagen.id}`).rejects.toThrow(/bis 2025 gebucht/);
    await expect(sql`update leased_vehicles set lease_end = null where id = ${wagen.id}`).rejects.toThrow(/bis 2025 gebucht/);
  }, 60_000);

  it("verlangt erst die früheren Jahre und nennt dafür „In Haben ab“ (Review #3143)", async () => {
    await reset("ist", "SKR04");
    await vehicles.createLeasedVehicle(actor, { ...elektro, leaseStart: "2024-05-01" });
    await expect(assets.bookDepreciation(actor, 2025, "2025-12-15")).rejects.toThrow(
      "Zuerst die Privatnutzung früherer Jahre buchen: Leasingwagen (2024). Lief ein Leasing schon vor deinem ersten Jahr in Haben oder hast du seine Privatnutzung bisher von Hand gebucht, trag beim Fahrzeug „In Haben ab“ ein.",
    );
    // Fehlen auch Jahre einer Anlage, nennt die Meldung beides wie der Knopf (Review #3143)
    await assets.createAsset(actor, {
      name: "Notebook",
      kind: "edv",
      method: "linear",
      acquisitionDate: "2023-01-10",
      cost: 180_000,
      usefulLifeMonths: 36,
      openingDate: "2024-01-01",
      openingBookValue: 120_000,
      disposalDate: null,
      note: "",
      privateUse: null,
    });
    await expect(assets.bookDepreciation(actor, 2025, "2025-12-15")).rejects.toThrow(
      /^Zuerst AfA und Privatnutzung früherer Jahre buchen: Notebook \(2024\); Leasingwagen \(2024\)\. Lief ein Leasing/,
    );
  }, 30_000);

  it("ohne Fahrzeug und Anlage nichts zu buchen; ungebucht löschbar", async () => {
    await reset("ist", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    await vehicles.deleteLeasedVehicle(actor, wagen.id);
    await expect(assets.bookDepreciation(actor, 2025, "2025-12-15")).rejects.toThrow("Für 2025 ist keine AfA (mehr) zu buchen.");
  }, 30_000);

  const dateien = async (jahr: number) => {
    const archiv = await import("../archiv/export-bookings.ts");
    const result = new Map<string, string>();
    for await (const datei of archiv.bookingFiles(jahr, false)) result.set(datei.path, new TextDecoder().decode(datei.content as Uint8Array));
    return result;
  };

  const fahrzeugeCsv = async (jahr: number) =>
    (await dateien(jahr))
      .get("anlagen/fahrzeuge.csv")!
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n");

  it("Jahresexport, Gesamtumsatz und offene Buchungen zählen das Fahrzeug mit", async () => {
    await reset("ist", "SKR04");
    const umsatz = await import("../auswertungen/gesamtumsatz.ts");
    const auswertung = await import("./assets-auswertung.ts");
    await vehicles.createLeasedVehicle(actor, elektro);
    expect((await dateien(2024)).has("anlagen/fahrzeuge.csv")).toBe(false);
    const zeilen = await fahrzeugeCsv(2025);
    expect(zeilen[0]).toBe(
      "Bezeichnung;Antrieb;Satz;Bruttolistenpreis;Umsatzsteuer;Leasing ab;In Haben ab;Leasing bis;Monate;Entnahme;Umsatzsteuer im Jahr;Gebucht;ID",
    );
    expect(zeilen[1]).toMatch(/^Leasingwagen;Elektro;0,25 %;80000,00;ja;2025-07-15;;;6;1200,00;729,60;nein;[0-9a-f-]{36}$/);
    // Gesamtumsatz (§ 19 UStG): die Bemessungsgrundlage je Monat, 6 × 640 €
    const items = (await umsatz.gesamtumsatzForYear(2025)).items.filter((i) => i.source === "privateUse");
    expect(items.map((i) => [i.occurredOn, i.net])).toEqual(
      [6, 7, 8, 9, 10, 11].map((m) => [`2025-${String(m + 1).padStart(2, "0")}-${m === 8 || m === 10 ? 30 : 31}`, 64_000]),
    );
    expect(await auswertung.offeneAfa(2025)).toEqual({ anlagen: 0, fahrzeuge: 1 });
    await assets.bookDepreciation(actor, 2025, "2025-12-15");
    expect(await auswertung.offeneAfa(2025)).toEqual({ anlagen: 0, fahrzeuge: 0 });
    expect((await dateien(2025)).get("anlagen/fahrzeuge.csv")).toMatch(/;ja;[0-9a-f-]{36}\r\n$/);
  }, 60_000);

  it("Jahresexport nennt „In Haben ab“; Gesamtumsatz erst ab diesem Monat (SKR03, Ist; Review #3143)", async () => {
    await reset("ist", "SKR03");
    const umsatz = await import("../auswertungen/gesamtumsatz.ts");
    // Seit Mai 2023 geleast (0,5 %), in Haben ab März 2026, bis Oktober 2026: 8 × 400 €, Umsatzsteuer 8 × 121,60 € = 972,80 €
    await vehicles.createLeasedVehicle(actor, { ...elektro, rate: 50, leaseStart: "2023-05-15", openingDate: "2026-03-01", leaseEnd: "2026-10-31" });
    expect((await dateien(2025)).has("anlagen/fahrzeuge.csv")).toBe(false);
    expect((await fahrzeugeCsv(2026))[1]).toMatch(
      /^Leasingwagen;Elektro;0,5 %;80000,00;ja;2023-05-15;2026-03-01;2026-10-31;8;3200,00;972,80;nein;[0-9a-f-]{36}$/,
    );
    expect((await umsatz.gesamtumsatzForYear(2025)).items.filter((i) => i.source === "privateUse")).toEqual([]);
    const monate = (await umsatz.gesamtumsatzForYear(2026)).items.filter((i) => i.source === "privateUse").map((i) => i.occurredOn?.slice(5, 7));
    expect(monate).toEqual(["03", "04", "05", "06", "07", "08", "09", "10"]);
  }, 60_000);

  it("ein neues Fahrzeug ändert den Stand, an dem der Entwurf der Gewinnermittlung hängt", async () => {
    await reset("ist", "SKR04");
    const stand = await import("../gewinnermittlung/stand.ts");
    const vorher = await stand.buchungsstand(db.db);
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    const mitFahrzeug = await stand.buchungsstand(db.db);
    expect(mitFahrzeug).not.toBe(vorher);
    await assets.bookDepreciation(actor, 2025, "2025-12-15");
    // Die gebuchten Monate ändern ihn ohnehin über das Journal; die Zeile des Jahres steht zusätzlich darin
    expect(await stand.buchungsstand(db.db)).not.toBe(mitFahrzeug);
    await vehicles.updateLeasedVehicle(actor, wagen.id, { ...elektro, name: "Umbenannt" });
    expect(await stand.buchungsstand(db.db)).not.toBe(mitFahrzeug);
  }, 30_000);

  it("als Kleinunternehmer ohne Umsatzsteuer; die Wahl bleibt gespeichert und gilt ab der Regelbesteuerung (Entscheidung von Thomas)", async () => {
    await reset("ist", "SKR03");
    await sql`update company set kleinunternehmer = true`;
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    expect(wagen.vat).toBe(true);
    const [imJahr] = await vehicles.listLeasedVehicles(2025);
    expect(imJahr!.privateUseYear).toMatchObject({ withdrawal: 120_000, vat: 0 });
    expect((await figures.computeVatFigures({ year: 2025, month: 7 })).kz81).toBe(0);

    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2026-01-01'`;
    const [danach] = await vehicles.listLeasedVehicles(2026);
    expect(danach!.privateUseYear).toMatchObject({ withdrawal: 240_000, vat: 12 * 12_160 });
    expect((await figures.computeVatFigures({ year: 2026, month: 1 })).kz81).toBe(64_000);
    expect((await figures.computeVatFigures({ year: 2025, month: 12 })).kz81).toBe(0);
  }, 30_000);

  it("Kleinunternehmer mit gespeicherter Wahl bucht die Privatnutzung ohne Umsatzsteuer (SKR04, Soll; Review #3143)", async () => {
    await reset("soll", "SKR04");
    await sql`update company set kleinunternehmer = true`;
    // Juli bis Dezember 2025 je 200 €, als Kleinunternehmer ohne Umsatzsteuer, obwohl die Wahl an ist
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    expect(wagen.vat).toBe(true);
    expect(await assets.bookDepreciation(actor, 2025, "2025-12-15")).toEqual({ booked: 0, vehicles: 1 });
    expect(await salden()).toEqual({ "2100": 120_000, "4639": -120_000 });
    expect(await sql`select year, private_use, private_use_vat from leased_vehicle_years where vehicle_id = ${wagen.id}`).toEqual([
      { year: 2025, private_use: 120_000, private_use_vat: 0 },
    ]);
  }, 60_000);

  it("„In Haben ab“: Monate davor zählen nicht, frühere Jahre verlangt das Buchen nicht; danach fest und im Siegel (SKR03, Soll; Entscheidung von Thomas)", async () => {
    await reset("soll", "SKR03");
    // Seit Mai 2023 geleast, bis Ende 2024 in der bisherigen Buchhaltung; 0,5 % nach dem Beginn (2023 über 60.000 €): 400 € je Monat
    const altvertrag = { ...elektro, leaseStart: "2023-05-15", rate: 50 as const, openingDate: "2025-01-01" };
    const wagen = await vehicles.createLeasedVehicle(actor, altvertrag);
    const [vorher] = await vehicles.listLeasedVehicles(2024);
    expect(vorher!.privateUseYear).toMatchObject({ months: [], withdrawal: 0 });
    expect(vorher!.pending).toBe(false);
    expect((await figures.computeVatFigures({ year: 2024, month: 12 })).kz81).toBe(0);
    const [ab] = await vehicles.listLeasedVehicles(2025);
    expect(ab!.privateUseYear).toMatchObject({ withdrawal: 480_000, vat: 12 * 12_160 });
    expect((await figures.computeVatFigures({ year: 2025, month: 1 })).kz81).toBe(64_000);

    expect(await assets.bookDepreciation(actor, 2025, "2025-12-15")).toEqual({ booked: 0, vehicles: 1 });
    expect(await salden()).toEqual({ "1800": 625_920, "1776": -145_920, "8921": -480_000 });

    await expect(vehicles.updateLeasedVehicle(actor, wagen.id, { ...altvertrag, openingDate: "2024-01-01" })).rejects.toThrow(/schon gebucht/);
    await expect(sql`update leased_vehicles set opening_date = '2024-01-01' where id = ${wagen.id}`).rejects.toThrow(/gebucht/);
    // Am Trigger vorbei geändert, meldet das Siegel des gebuchten Jahres die Abweichung
    await sql`alter table leased_vehicles disable trigger leased_vehicles_booked`;
    await sql`update leased_vehicles set opening_date = '2025-02-01' where id = ${wagen.id}`;
    await sql`alter table leased_vehicles enable trigger leased_vehicles_booked`;
    expect((await sql`select tabelle from haben_integrity_problems()`).map((r) => r.tabelle)).toContain("leased_vehicle_years");
  }, 60_000);

  it("„In Haben ab“ ist ein Monatserster nach „Leasing ab“, auch in der Datenbank", async () => {
    await reset("ist", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    await expect(sql`update leased_vehicles set opening_date = '2026-01-15' where id = ${wagen.id}`).rejects.toThrow(/leased_vehicles_opening_date/);
    await expect(sql`update leased_vehicles set opening_date = '2025-07-01' where id = ${wagen.id}`).rejects.toThrow(/leased_vehicles_opening_date/);
    await expect(sql`update leased_vehicles set opening_date = '2026-01-01', lease_end = '2025-12-31' where id = ${wagen.id}`).rejects.toThrow(
      /leased_vehicles_opening_date/,
    );
    await sql`update leased_vehicles set opening_date = '2025-08-01' where id = ${wagen.id}`;
  }, 30_000);

  it("in GmbH und UG keine Privatnutzung als Entnahme", async () => {
    await reset("soll", "SKR04", "gmbh");
    await expect(vehicles.createLeasedVehicle(actor, elektro)).rejects.toThrow(/Einzelunternehmen/);
    // Ungebucht sperrt die Rechtsform nicht: Wer danach zur GmbH wechselt, kann das Fahrzeug nicht mehr ändern (Review #3143)
    await reset("soll", "SKR04");
    const wagen = await vehicles.createLeasedVehicle(actor, elektro);
    await sql`update company set rechtsform = 'gmbh'`;
    await expect(vehicles.updateLeasedVehicle(actor, wagen.id, { ...elektro, listPrice: 7_000_000 })).rejects.toThrow(
      /nur im Einzelunternehmen und in der GbR/,
    );
  }, 30_000);
});
