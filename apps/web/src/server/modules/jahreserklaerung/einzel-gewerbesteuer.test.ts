import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Gewerbesteuer im gewerblichen Einzelunternehmen (#3638): Freibetrag 24.500 € auch für natürliche Personen (§ 11 Abs. 1
 * Satz 3 Nr. 1 GewStG), Hinzurechnung aus der EÜR oder den Salden, Messbetrag und Gewerbesteuer für die Anlage G (§ 35 EStG).
 */
const actor = "test-user";
const HEUTE = "2026-01-15";
const KONTEN = {
  SKR03: {
    privat: "1800",
    einlage: "1890",
    erloes: "8400",
    miete: "4210",
    zinsen: "2110",
    steuerzinsen: "2107",
    gebuehren: "2141",
    gewst: "4320",
    bank: "1200",
  },
  SKR04: {
    privat: "2100",
    einlage: "2180",
    erloes: "4400",
    miete: "6310",
    zinsen: "7310",
    steuerzinsen: "7305",
    gebuehren: "7355",
    gewst: "7610",
    bank: "1800",
  },
} as const;
type Rahmen = keyof typeof KONTEN;

describe.skipIf(!testDatabaseUrl)("Einzelunternehmen: Gewerbesteuer (Postgres)", () => {
  let sql: postgres.Sql;
  let jahreserklaerung: typeof import("./index.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    jahreserklaerung = await import("./index.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate annual_submissions, corporate_tax_inputs, accounting_transitions, year_closings, journal_entries, own_accounts, company cascade`;
  });

  const firma = (kr: Rahmen, einkunftsart: "gewerbe" | "selbstaendig" | null = "gewerbe", rechtsform = "einzelunternehmen") =>
    sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, rechtsform, kontenrahmen, versteuerung, einkunftsart)
      values (1, 'Testperson A', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', ${rechtsform}, ${kr}, 'ist', ${einkunftsart})`;

  const buche = (date: string, soll: string, haben: string, betrag: number, taxCode?: "USt19") =>
    buchhaltung.createManualEntry(
      actor,
      {
        date,
        description: "Test",
        lines: [
          { account: soll, debit: betrag, credit: 0 },
          { account: haben, debit: 0, credit: betrag, ...(taxCode ? { taxCode } : {}) },
        ],
      },
      date > HEUTE ? date : HEUTE,
    );

  /** Bilanz ab 2027, das EÜR-Jahr 2026 ist abgeschlossen */
  async function wechselZurBilanz(balances: { account: string; saldo: number }[], corrections: { bezeichnung: string; betrag: number; begruendung: string }[]) {
    await sql`insert into year_closings(year) values(2026)`;
    const { bilanzEntwurf, bilanzFestschreiben } = await import("../gewinnermittlung/index.ts");
    const { stand } = await bilanzEntwurf({ year: 2027, kind: "wechsel" }, "2028-03-01");
    await bilanzFestschreiben(actor, { year: 2027, kind: "wechsel", stand, balances, corrections, bestaetigt: true }, "2028-03-01");
  }

  /** Erlös 59.500 € brutto, Miete 1.000 €: Gewinn laut EÜR 58.500 € */
  async function euerFirma(kr: Rahmen) {
    await firma(kr);
    await buche("2025-03-01", KONTEN[kr].privat, KONTEN[kr].erloes, 5_950_000, "USt19");
    await buche("2025-04-01", KONTEN[kr].miete, KONTEN[kr].einlage, 100_000);
  }

  const jahr = async (year: number) => jahreserklaerung.einzelGewerbesteuerJahr(year, (await jahreserklaerung.annualOverview(year, HEUTE)).est!.gewinn);
  const ANGABEN = { hebesatz: 400, verlustvortrag: 0, kuerzungen: 0 };

  for (const kr of ["SKR03", "SKR04"] as const) {
    it(`EÜR: Freibetrag nach dem Abrunden, Messbetrag, Hebesatz und Hinzurechnung aus den Ausgaben (${kr})`, async () => {
      await euerFirma(kr);
      await buche("2025-05-01", KONTEN[kr].zinsen, KONTEN[kr].einlage, 12_345);
      // Nachzahlungszinsen zur Umsatzsteuer stehen in der EÜR bei den Nebenleistungen, zählen aber zu den Entgelten für Schulden
      await buche("2025-06-01", KONTEN[kr].steuerzinsen, KONTEN[kr].einlage, 1_000);
      // Verwaltungskostenbeiträge des Darlehens sind keine Entgelte für Schulden (R 8.1 Abs. 1 Satz 9 GewStR)
      await buche("2025-06-02", KONTEN[kr].gebuehren, KONTEN[kr].einlage, 3_000);
      expect(await jahr(2025)).toEqual({ mehrereBetriebe: false, angaben: null, gespeichert: false, steuer: null, anlageG: null });

      await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, ANGABEN);
      const g = await jahr(2025);
      expect(g?.gespeichert).toBe(true);
      // 58.336,55 € → 58.300 € − 24.500 € = 33.800 €, × 3,5 % = 1.183 €, × 400 % = 4.732 €
      expect(g?.steuer).toMatchObject({
        gewinn: 5_833_655,
        hinzurechnung: 0,
        ertragVorVerlust: 5_833_655,
        freibetrag: 2_450_000,
        gewerbeertrag: 3_380_000,
        messbetrag: 118_300,
        gewst: 473_200,
        erklaerungsgruende: ["gewerbeertrag"],
      });
      expect(g?.steuer?.hinzurechnungen.map((z) => [z.art, z.brutto, z.betrag])).toEqual([
        ["zinsen", 13_345, 13_345],
        ["unbeweglich", 100_000, 50_000],
      ]);
      expect(g?.anlageG).toEqual({ messbetrag: { betrag: 118_300, laut: "rechnung" }, gewst: { betrag: 473_200, laut: "rechnung" } });
    }, 60_000);

    it(`Bilanz: steuerlicher Bilanzgewinn mit Übergangsgewinn, Hinzurechnung aus den Salden (${kr})`, async () => {
      await firma(kr);
      const k = KONTEN[kr];
      await wechselZurBilanz(
        [{ account: k.bank, saldo: 200_000_000 }],
        [{ bezeichnung: "Warenbestand", betrag: 1_000_000, begruendung: "In der EÜR bereits abgesetzte Waren laut Inventur." }],
      );
      // Miete auf einem eigenen Sachkonto unter der Miete: zählt über das Konto der Elternkategorie
      const { createOwnAccount } = await import("../eigene-konten/index.ts");
      const eigenes = kr === "SKR03" ? "4212" : "6312";
      await createOwnAccount(actor, { account: eigenes, name: "Miete Lager", parentCategory: "miete" });
      await buche("2027-03-01", k.privat, k.erloes, 119_011_900, "USt19");
      await buche("2027-04-01", eigenes, k.einlage, 60_000_000);
      await buche("2027-05-01", k.gewst, k.einlage, 500_000);
      await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2027, ANGABEN);

      const g = await jahr(2027);
      // Erlös 1.000.100 € − Miete 600.000 € + Übergang 10.000 €; die Gewerbesteuer mindert den Gewinn nicht (§ 4 Abs. 5b EStG)
      expect(g?.steuer?.gewinn).toBe(41_010_000);
      // Die Hälfte der Miete, 300.000 €, über 200.000 € zu einem Viertel
      expect(g?.steuer?.hinzurechnungen.map((z) => [z.art, z.brutto, z.betrag])).toEqual([["unbeweglich", 60_000_000, 30_000_000]]);
      expect(g?.steuer).toMatchObject({ hinzurechnung: 2_500_000, gewerbeertrag: 41_060_000, messbetrag: 1_437_100, gewst: 5_748_400 });

      // Der Vorschlag fürs Folgejahr rechnet auch das Vorjahr aus der Bilanz: 1.000.000 € − (410.100 € + 25.000 €)
      await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2027, { ...ANGABEN, verlustvortrag: 100_000_000 });
      expect((await jahreserklaerung.einzelGewerbesteuerJahr(2028, 0))?.angaben?.verlustvortrag).toBe(56_490_000);
    }, 60_000);
  }

  it("zieht Kürzungen nach § 9 GewStG ab", async () => {
    await euerFirma("SKR03");
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, kuerzungen: 500_000 });
    // 58.500 € − 5.000 € − 24.500 € = 29.000 €, × 3,5 % = 1.015 €, × 400 % = 4.060 €
    expect((await jahr(2025))?.steuer).toMatchObject({ kuerzungen: 500_000, ertragVorVerlust: 5_350_000, messbetrag: 101_500, gewst: 406_000 });
  }, 60_000);

  it("rundet den Messbetrag auf volle Euro ab, auch für die Anlage G (#3816)", async () => {
    await euerFirma("SKR03");
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, kuerzungen: 510_000 });
    const g = await jahr(2025);
    // 58.500 € − 5.100 € − 24.500 € = 28.900 €, × 3,5 % = 1.011,50 €, abgerundet 1.011 €, × 400 % = 4.044 €
    expect(g?.steuer).toMatchObject({ gewerbeertrag: 2_890_000, messbetrag: 101_100, gewst: 404_400 });
    expect(g?.anlageG).toEqual({ messbetrag: { betrag: 101_100, laut: "rechnung" }, gewst: { betrag: 404_400, laut: "rechnung" } });
  }, 60_000);

  it("schlägt im ersten Bilanzjahr aus dem EÜR-Vorjahr vor", async () => {
    const k = KONTEN.SKR03;
    await firma("SKR03");
    await buche("2026-01-10", k.miete, k.einlage, 500_000);
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2026, { ...ANGABEN, verlustvortrag: 100_000 });
    await wechselZurBilanz([{ account: k.bank, saldo: 100_000 }], []);
    expect((await jahreserklaerung.einzelGewerbesteuerJahr(2027, 0))?.angaben).toMatchObject({ hebesatz: 400, verlustvortrag: 600_000 });
  }, 60_000);

  // § 35 Abs. 1 EStG: festgesetzter Messbetrag und tatsächlich zu zahlende Gewerbesteuer; ohne Gewerbesteuerbescheid ist sie
  // Messbetrag laut Bescheid × Hebesatz (§ 16 Abs. 1 GewStG)
  it("Werte laut Bescheid gehen in der Anlage G vor, jeder für sich, und gelten wie die Kürzungen nicht fürs Folgejahr", async () => {
    await euerFirma("SKR03");
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, messbetragBescheid: 120_000 });
    expect((await jahr(2025))?.anlageG).toEqual({ messbetrag: { betrag: 120_000, laut: "bescheid" }, gewst: { betrag: 480_000, laut: "rechnung" } });
    // Auch 0 € ist ein Bescheid
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, gewstBescheid: 0 });
    const mit = await jahr(2025);
    expect(mit?.anlageG).toEqual({ messbetrag: { betrag: 119_000, laut: "rechnung" }, gewst: { betrag: 0, laut: "bescheid" } });
    expect(mit?.steuer).toMatchObject({ messbetrag: 119_000, gewst: 476_000 });
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, kuerzungen: 5_000, messbetragBescheid: 120_000, gewstBescheid: 480_000 });
    expect((await jahr(2026))?.angaben).toEqual({ ...ANGABEN, messbetragBescheid: null, gewstBescheid: null });
  }, 60_000);

  it("schlägt ohne Eintrag Hebesatz und Gewerbeverlust aus dem Werteblatt des Vorjahres vor", async () => {
    await firma("SKR04");
    await buche("2025-04-01", KONTEN.SKR04.miete, KONTEN.SKR04.einlage, 500_000);
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, hebesatz: 250, verlustvortrag: 100_000 });
    expect((await jahr(2025))?.steuer).toMatchObject({
      gewinn: -500_000,
      messbetrag: 0,
      gewst: 0,
      verlustvortrag: 600_000,
      erklaerungsgruende: ["fehlbetrag"],
    });
    await buche("2026-01-10", KONTEN.SKR04.privat, KONTEN.SKR04.erloes, 5_950_000, "USt19");
    const folgejahr = await jahr(2026);
    expect(folgejahr).toMatchObject({ gespeichert: false, angaben: { hebesatz: 250, verlustvortrag: 600_000 } });
    expect(folgejahr?.steuer).toMatchObject({ verlustabzug: 600_000, gewerbeertrag: 2_900_000, erklaerungsgruende: ["gewerbeertrag", "fehlbetrag"] });
    // Mindesthebesatz ab 2027 (§ 16 Abs. 4 Satz 2, § 36 Abs. 5b GewStG)
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2026, { ...ANGABEN, hebesatz: 250 });
    expect((await jahr(2027))?.angaben?.hebesatz).toBe(280);
  }, 60_000);

  it("nur im gewerblichen Einzelunternehmen, auch als e. K.", async () => {
    await firma("SKR03", "selbstaendig");
    expect(await jahreserklaerung.einzelGewerbesteuerJahr(2025, 5_000_000)).toBeNull();
    const speichern = () => jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, ANGABEN);
    await expect(speichern()).rejects.toThrow("Die Gewerbesteuer rechnet Haben hier nur für ein Einzelunternehmen mit Gewerbebetrieb.");
    await sql`update company set einkunftsart = null`;
    expect(await jahreserklaerung.einzelGewerbesteuerJahr(2025, 5_000_000)).toBeNull();
    for (const rechtsform of ["gbr", "gmbh"]) {
      await sql`update company set einkunftsart = 'gewerbe', rechtsform = ${rechtsform}`;
      expect(await jahreserklaerung.einzelGewerbesteuerJahr(2025, 5_000_000)).toBeNull();
      await expect(speichern()).rejects.toThrow("nur für ein Einzelunternehmen");
    }
    await sql`update company set rechtsform = 'ek'`;
    await speichern();
    expect((await jahreserklaerung.einzelGewerbesteuerJahr(2025, 5_050_000))?.steuer?.messbetrag).toBe(91_000);
  }, 60_000);

  // Jeder Gewerbebetrieb ist ein eigener Steuergegenstand (§ 2 Abs. 1 GewStG)
  it("rechnet bei mehreren Betrieben nicht", async () => {
    await euerFirma("SKR03");
    await jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, ANGABEN);
    await sql`update company set mehrere_betriebe = true`;
    expect(await jahr(2025)).toEqual({ mehrereBetriebe: true, angaben: null, gespeichert: false, steuer: null, anlageG: null });
    await expect(jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, ANGABEN)).rejects.toThrow("mehreren Betrieben");
  }, 60_000);

  it("prüft die Angaben wie bei der GbR und lässt deren Angaben stehen", async () => {
    await euerFirma("SKR03");
    await sql`insert into corporate_tax_inputs (year, data) values (2025, ${JSON.stringify({ gbrGewerbesteuer: { ...ANGABEN, hebesatz: 300 } })}::text::jsonb)`;
    expect((await jahr(2025))?.angaben).toBeNull();
    const speichern = (patch: object) => jahreserklaerung.saveEinzelGewerbesteuerAngaben(actor, 2025, { ...ANGABEN, ...patch });
    await expect(speichern({ hebesatz: 199 })).rejects.toThrow("Der Hebesatz beträgt 2025 mindestens 200 %.");
    await expect(speichern({ hebesatz: 1501 })).rejects.toThrow("Hebesatz bitte prüfen.");
    await expect(speichern({ messbetragBescheid: -1 })).rejects.toThrow("Betrag nicht negativ.");
    await expect(speichern({ messbetragBescheid: 100_000_000_001 })).rejects.toThrow("Betrag zu groß.");
    await speichern({});
    const [zeile] = await sql`select data from corporate_tax_inputs where year = 2025`;
    expect(zeile?.data).toMatchObject({ gbrGewerbesteuer: { hebesatz: 300 }, einzelGewerbesteuer: { hebesatz: 400, messbetragBescheid: null } });
  }, 60_000);
});
