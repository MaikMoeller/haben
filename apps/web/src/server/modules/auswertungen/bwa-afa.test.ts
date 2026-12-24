import { WIRTSCHAFTSJAHR_KALENDERJAHR, bwaZeitraum, type ZeitraumArt } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { AssetInput } from "../buchhaltung/assets.ts";

/*
 * AfA monatlich anteilig in der BWA (#1635): Die Anlagen stehen vor und nach dem Buchen gleich in den Monaten, über das Jahr
 * ergibt die BWA den Gewinn der EÜR bzw. den Jahresüberschuss der GuV. Alle Daten sind erfunden.
 */

const actor = "test-user";

/** Ohne Übernahme (openingDate null) wie eine Anschaffung aus einem gebuchten Beleg (belege/documents.ts) */
type Anlage = Omit<AssetInput, "openingDate" | "openingBookValue"> & { openingDate: string | null; openingBookValue: number | null };

// Kamera: linear 48 Monate ab März, 50 € im Monat, 2026 zehn Monate
const kamera: Anlage = {
  name: "Kamera",
  kind: "sonstiges",
  method: "linear",
  acquisitionDate: "2026-03-10",
  cost: 240_000,
  usefulLifeMonths: 48,
  openingDate: null,
  openingBookValue: null,
  disposalDate: null,
  note: "",
};
// Drehbank: zum 01.01.2026 übernommen, 24 Restmonate zu 50 €, am 15.07. entnommen: sieben Monate AfA, Restbuchwert 850 €
const drehbank: Anlage = {
  ...kamera,
  name: "Drehbank",
  acquisitionDate: "2024-01-10",
  openingDate: "2026-01-01",
  openingBookValue: 120_000,
  disposalDate: "2026-07-15",
  disposalWithdrawal: { value: 80_000, inputVat: true },
};
// Notebook (digital, § 7 Abs. 1 EStG mit BMF 22.02.2022): voll im April
const notebook: Anlage = { ...kamera, name: "Notebook", kind: "edv", method: "digital", acquisitionDate: "2026-04-02", cost: 150_000 };
// Monitore als Sammelposten: ein Fünftel (180 €) auf Juni bis Dezember
const monitore: Anlage = { ...kamera, name: "Monitore", method: "sammelposten", acquisitionDate: "2026-06-08", cost: 90_000, usefulLifeMonths: 60 };
// Firmenwagen: zum 01.01.2026 übernommen, 500 € AfA im Monat; im Einzelunternehmen 1 % von 45.000 € Privatnutzung
const firmenwagen: Anlage = {
  ...kamera,
  name: "Firmenwagen",
  kind: "kfz",
  acquisitionDate: "2025-02-01",
  cost: 3_600_000,
  usefulLifeMonths: 72,
  openingDate: "2026-01-01",
  openingBookValue: 3_050_000,
};
const privatnutzung = { listPrice: 4_500_000, drive: "verbrenner" as const, rate: 100 as const, vat: true };

describe.skipIf(!testDatabaseUrl)("AfA anteilig in der BWA (Postgres, #1635)", () => {
  let sql: postgres.Sql;
  let assets: typeof import("../buchhaltung/assets.ts");
  let reports: typeof import("./reports.ts");
  let bwa: typeof import("./bwa.ts");
  let form01: typeof import("./bwa-form01.ts");
  let abschluss: typeof import("../jahresabschluss/abschluss.ts");
  let iab: typeof import("../buchhaltung/iab.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("../buchhaltung/assets.ts");
    reports = await import("./reports.ts");
    bwa = await import("./bwa.ts");
    form01 = await import("./bwa-form01.ts");
    abschluss = await import("../jahresabschluss/abschluss.ts");
    iab = await import("../buchhaltung/iab.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function reset(versteuerung: "ist" | "soll", kontenrahmen: "SKR03" | "SKR04", rechtsform: string) {
    await leeren(sql)`truncate iab_zuordnungen, iab_abzuege, asset_depreciations, assets, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, rechtsform)
      values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', ${rechtsform})`;
  }

  const bericht = (art: Exclude<ZeitraumArt, "frei">, monat?: number) =>
    bwa.bwaBericht(bwaZeitraum(art, 2026, monat, WIRTSCHAFTSJAHR_KALENDERJAHR), "vorperiode");
  const wert = async (key: string, art: Exclude<ZeitraumArt, "frei">, monat?: number) => (await bericht(art, monat)).zeilen.find((z) => z.key === key)!.betrag;
  const abschreibungen = (monat: number) => wert("abschreibungen", "monat", monat);

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`Einzelunternehmen: Monate, Abgang, Privatnutzung, Jahr gleich EÜR vor und nach dem Buchen (${kontenrahmen}, ${versteuerung})`, async () => {
      await reset(versteuerung, kontenrahmen, "einzelunternehmen");
      for (const a of [kamera, drehbank, notebook, monitore]) await assets.createAsset(actor, a as AssetInput);
      await assets.createAsset(actor, { ...firmenwagen, privateUse: privatnutzung } as AssetInput);

      const pruefen = async (wann: string) => {
        // Januar: Firmenwagen und Drehbank; März mit Kamera; April mit Notebook; Juni mit dem ersten Siebtel der Monitore
        expect([await abschreibungen(1), await abschreibungen(3), await abschreibungen(4)], wann).toEqual([55_000, 60_000, 210_000]);
        expect(await abschreibungen(6), wann).toBe(60_000 + 2_571);
        // August nach der Entnahme der Drehbank: ohne sie
        expect(await abschreibungen(8), wann).toBe(55_000 + 2_571);
        // Restbuchwert und Entnahme im Abgangsmonat, sonst nicht
        expect([await wert("buchwertAnlagenabgang", "monat", 7), await wert("buchwertAnlagenabgang", "monat", 6)], wann).toEqual([85_000, 0]);
        expect(await wert("sonstigeErloese", "monat", 7), wann).toBe(45_000 + 80_000);
        // Privatnutzung je Monat
        expect(await wert("sonstigeErloese", "monat", 3), wann).toBe(45_000);
        // Über das Jahr: der Gewinn der EÜR
        expect(await wert("gewinnEuer", "jahr"), wann).toBe((await reports.euerForYear(2026)).gewinn);
        expect(await wert("abschreibungen", "jahr"), wann).toBe(12 * 50_000 + 35_000 + 50_000 + 150_000 + 18_000);
      };
      await pruefen("vor dem Buchen");
      expect((await bericht("monat", 3)).afaAnteilig).toBe(true);

      // Drilldown und „Warum?“: je Anlage, mit Link
      const details = (await bwa.bwaZeileDetails(bwaZeitraum("monat", 2026, 3, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen")).flatMap((g) => g.vorgaenge);
      expect(details.map((v) => [v.text, v.anlage?.ausPlan, v.betrag]).sort()).toEqual([
        ["Drehbank · anteilig", true, 5_000],
        ["Firmenwagen · anteilig", true, 50_000],
        ["Kamera · anteilig", true, 5_000],
      ]);
      // Das Notebook fällt ganz in den April: kein Monatsanteil
      const april = (await bwa.bwaZeileDetails(bwaZeitraum("monat", 2026, 4, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen")).flatMap((g) => g.vorgaenge);
      expect(april.find((v) => v.anlage?.name === "Notebook")?.text).toBe("Notebook · voll im Anschaffungsmonat");
      // Über das Jahr je Anlage eine Zeile; zusammen die Abschreibungen des Jahres
      const imJahr = (await bwa.bwaZeileDetails(bwaZeitraum("jahr", 2026, undefined, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen")).flatMap(
        (g) => g.vorgaenge,
      );
      expect(imJahr.map((v) => [v.text, v.betrag]).sort()).toEqual([
        ["Drehbank · 7\u00a0Monate anteilig", 35_000],
        ["Firmenwagen · 12\u00a0Monate anteilig", 600_000],
        ["Kamera · 10\u00a0Monate anteilig", 50_000],
        ["Monitore · 7\u00a0Monate anteilig", 18_000],
        ["Notebook · voll im Anschaffungsmonat", 150_000],
      ]);
      expect(imJahr.reduce((s, v) => s + v.betrag, 0)).toBe(await wert("abschreibungen", "jahr"));
      const warum = await bwa.bwaWarum(bwaZeitraum("monat", 2026, 3, WIRTSCHAFTSJAHR_KALENDERJAHR), "vorperiode", "abschreibungen");
      expect(warum?.teile.map((t) => [t.name, t.differenz, t.anlageId !== null])).toEqual([["Kamera", 5_000, true]]);
      expect(warum?.mitAnlagen).toBe(true);

      await assets.bookDepreciation(actor, 2026, "2026-12-05");
      await pruefen("nach dem Buchen");
      expect((await bericht("monat", 12)).afaAnteilig).toBe(true);
    }, 90_000);
  }

  it("von Hand gebuchte AfA ohne Anlage bleibt am Buchungstag (SKR03, Ist)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    await assets.createAsset(actor, kamera as AssetInput);
    // Im Formular gesperrt (Nebenbuch Anlagen), aber etwa aus einem Import der Vorbuchhaltung möglich
    const { withActor } = await import("../../db/actor.ts");
    const ledger = await import("../buchhaltung/ledger.ts");
    await withActor(actor, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date: "2026-05-20",
        description: "AfA Altgerät",
        sourceType: "manuell",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: "4830", debit: 12_300, credit: 0, taxCode: null },
          { account: "1890", debit: 0, credit: 12_300, taxCode: null },
        ],
      }),
    );
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    expect([await abschreibungen(5), await abschreibungen(6), await abschreibungen(12)]).toEqual([5_000 + 12_300, 5_000, 5_000]);
    expect(await wert("gewinnEuer", "jahr")).toBe((await reports.euerForYear(2026)).gewinn);
  }, 60_000);

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "soll"],
    ["SKR04", "ist"],
  ] as const) {
    it(`GmbH: Form 01 anteilig, Jahr gleich Jahresüberschuss vor und nach dem Buchen (${kontenrahmen}, ${versteuerung})`, async () => {
      await reset(versteuerung, kontenrahmen, "gmbh");
      for (const a of [kamera, { ...drehbank, disposalWithdrawal: null }, notebook, monitore, firmenwagen]) await assets.createAsset(actor, a as AssetInput);
      const jahr = async () => wert("vorlaeufigesErgebnis", "jahr");
      const vorher = await jahr();
      expect([await abschreibungen(1), await abschreibungen(3), await abschreibungen(4), await abschreibungen(8)]).toEqual([55_000, 60_000, 210_000, 57_571]);
      const juli = bwaZeitraum("monat", 2026, 7, WIRTSCHAFTSJAHR_KALENDERJAHR);
      const vermerkVorher = (await form01.bwaForm01Nachweis(juli)).find((z) => z.key === "neutralAufwand")?.davon.map((d) => d.vermerk);
      expect(vermerkVorher).toEqual(["laut Anlagenverzeichnis"]);
      // Abgang ohne Erlös: der Restbuchwert im Juli als neutraler Aufwand, im Juni nicht
      expect([await wert("neutralAufwand", "monat", 7), await wert("neutralAufwand", "monat", 6)]).toEqual([85_000, 0]);
      const { anlagen } = await form01.bwaForm01Details(bwaZeitraum("monat", 2026, 3, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen");
      expect(anlagen.map((a) => [a.name, a.betrag])).toEqual([
        ["Firmenwagen", 50_000],
        ["Drehbank", 5_000],
        ["Kamera", 5_000],
      ]);

      await assets.bookDepreciation(actor, 2026, "2026-12-05");
      expect([await abschreibungen(1), await abschreibungen(3), await abschreibungen(12)]).toEqual([55_000, 60_000, 57_571]);
      const guv = await abschluss.jahresabschluss(2026, "2027-06-30");
      if (!guv.kapitalgesellschaft) throw new Error("GmbH erwartet");
      expect([vorher, await jahr()]).toEqual([guv.report.jahresergebnis, guv.report.jahresergebnis]);
      expect(guv.report.jahresergebnis).toBeLessThan(0);
      // Gebucht kommt der Restbuchwert aus dem Journal, die Anlage steht weiter darunter
      expect((await form01.bwaForm01Details(juli, "neutralAufwand")).anlagen.map((a) => [a.name, a.betrag])).toEqual([["Drehbank", 85_000]]);
      const nachweis = await form01.bwaForm01Nachweis(juli);
      expect(nachweis.find((z) => z.key === "neutralAufwand")?.davon).toEqual([{ konto: null, bezeichnung: "Drehbank", betrag: 85_000, vermerk: "gebucht" }]);
      expect(await wert("neutralAufwand", "monat", 7)).toBe(85_000);
    }, 90_000);
  }

  /** Maschine ab Januar, 12.000 € auf zehn Jahre (100 € im Monat), 1.000 € IAB herabgesetzt; im Einzelunternehmen dazu 2.000 € Sonder-AfA */
  async function maschine(sonderAfa: boolean) {
    const abzug = await iab.iabErfassen(actor, { jahr: 2025, betrag: 100_000, art: "altbestand" });
    const m = await assets.createAsset(actor, {
      ...kamera,
      name: "Maschine",
      acquisitionDate: "2026-01-01",
      cost: 1_200_000,
      usefulLifeMonths: 120,
    } as AssetInput);
    await iab.iabZuordnen(actor, m.id, { iabId: abzug.id, hinzurechnung: 100_000, herabsetzung: 100_000, nutzungBestaetigt: true });
    if (sonderAfa) await assets.updateAsset(actor, m.id, { name: "Maschine", specialDepreciation: [{ year: 2026, amount: 200_000 }] });
  }

  it("IAB: je Monat der Plan ohne Herabsetzung, die Abweichung und die Sonder-AfA im Dezember; Jahr gleich EÜR (SKR04, Ist)", async () => {
    await reset("ist", "SKR04", "einzelunternehmen");
    await maschine(true);
    for (const wann of ["vor dem Buchen", "nach dem Buchen"]) {
      expect([await abschreibungen(1), await abschreibungen(11)], wann).toEqual([10_000, 10_000]);
      expect(await abschreibungen(12), wann).toBe(10_000 - 10_000 + 200_000);
      expect(await wert("abschreibungen", "jahr"), wann).toBe(110_000 + 200_000);
      expect(await wert("gewinnEuer", "jahr"), wann).toBe((await reports.euerForYear(2026)).gewinn);
      // Im Dezember neben dem Monatsanteil die Abweichung der Jahres-AfA, nicht als zweiter Anteil
      const dezember = (await bwa.bwaZeileDetails(bwaZeitraum("monat", 2026, 12, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen")).flatMap((g) => g.vorgaenge);
      expect(
        dezember.filter((v) => v.anlage?.verteilung).map((v) => [v.text, v.betrag]),
        wann,
      ).toEqual([
        ["Maschine · Abweichung der Jahres-AfA", -10_000],
        ["Maschine · anteilig", 10_000],
      ]);
      if (wann === "vor dem Buchen") await assets.bookDepreciation(actor, 2026, "2026-12-05");
    }
  }, 60_000);

  it("GmbH rechnet handelsrechtlich: ohne IAB-Herabsetzung (SKR03, Ist)", async () => {
    await reset("ist", "SKR03", "gmbh");
    await maschine(false);
    expect([await abschreibungen(1), await abschreibungen(12), await wert("abschreibungen", "jahr")]).toEqual([10_000, 10_000, 120_000]);
  }, 60_000);

  // Altkamera: linear ab November 2025, 50 € im Monat; Drucker: ab Januar 2026 20 € im Monat, am 20.05. verschrottet
  const altkamera: Anlage = { ...kamera, name: "Altkamera", acquisitionDate: "2025-11-05" };
  const drucker: Anlage = { ...kamera, name: "Drucker", acquisitionDate: "2026-01-15", cost: 120_000, usefulLifeMonths: 60, disposalDate: "2026-05-20" };

  it("Vergleich und freier Zeitraum über den Jahreswechsel, Vorgänge je Monat im „Warum?“, Restbuchwert laut Plan (SKR03, Ist)", async () => {
    await reset("ist", "SKR03", "einzelunternehmen");
    for (const a of [altkamera, kamera, drucker]) await assets.createAsset(actor, a as AssetInput);
    const frei = { von: "2025-11-01", bis: "2026-04-30" };
    const abschreibungenFrei = async () => (await bwa.bwaBericht(frei, "keiner")).zeilen.find((z) => z.key === "abschreibungen")!.betrag;
    const januar = async () => (await bericht("monat", 1)).zeilen.find((z) => z.key === "abschreibungen")!;

    for (const wann of ["2025 nicht gebucht", "2025 gebucht"]) {
      // Januar 2026 mit Altkamera und Drucker, verglichen mit Dezember 2025 (nur Altkamera)
      expect([(await januar()).betrag, (await januar()).vergleich], wann).toEqual([7_000, 5_000]);
      // November 2025 bis April 2026: Altkamera sechs, Kamera zwei, Drucker vier Monate
      expect(await abschreibungenFrei(), wann).toBe(30_000 + 10_000 + 8_000);
      if (wann === "2025 nicht gebucht") await assets.bookDepreciation(actor, 2025, "2025-12-05");
    }

    // „Warum?“ im zweiten Quartal: die Kamera mit drei Monatsanteilen statt einem, der Drucker mit zwei statt drei
    const warum = await bwa.bwaWarum(bwaZeitraum("quartal", 2026, 2, WIRTSCHAFTSJAHR_KALENDERJAHR), "vorperiode", "abschreibungen");
    expect(warum?.teile.map((t) => [t.name, t.differenz, t.anzahl, t.anzahlVergleich, t.jeVorgang])).toEqual([
      ["Kamera", 10_000, 3, 1, 5_000],
      ["Drucker", -2_000, 2, 3, 2_000],
    ]);

    // Der Restbuchwert des Druckers kommt vor dem Buchen aus dem Plan, nicht anteilig
    const abgang = (await bwa.bwaZeileDetails(bwaZeitraum("monat", 2026, 5, WIRTSCHAFTSJAHR_KALENDERJAHR), "buchwertAnlagenabgang")).flatMap(
      (g) => g.vorgaenge,
    );
    expect(abgang.map((v) => [v.datum, v.text, v.betrag])).toEqual([["2026-05-20", "Drucker · laut Anlagenverzeichnis", 110_000]]);
  }, 90_000);

  it("GmbH: im Drilldown je Konto eine Zeile mit allen Monatsanteilen, vor und nach dem Buchen (SKR04, Soll)", async () => {
    await reset("soll", "SKR04", "gmbh");
    await assets.createAsset(actor, kamera as AssetInput);
    const konten = async () =>
      (await form01.bwaForm01Details(bwaZeitraum("quartal", 2026, 2, WIRTSCHAFTSJAHR_KALENDERJAHR), "abschreibungen")).konten.map((k) => [k.konto, k.betrag]);
    expect(await konten()).toEqual([["6220", 15_000]]);
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    expect(await konten()).toEqual([["6220", 15_000]]);
  }, 60_000);
});
