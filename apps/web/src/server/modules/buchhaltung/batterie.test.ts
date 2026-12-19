import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { assetInputSchema } from "./asset-schema.ts";

/*
 * Batterieabschlag für Elektroautos vor 2019 und Plug-in-Hybride vor 2023 mit 1 % (#3132, Nachteilsausgleich
 * nach § 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG): Die Entnahme rechnet mit dem geminderten Listenpreis (BMF vom 05.11.2021,
 * Rdnr. 7 und 8), die Umsatzsteuer mit dem vollen (UStAE 15.23 Abs. 5 Satz 4 Nr. 1 Buchst. a Satz 2). BMF-Beispiel 1:
 * 2018, 25,4 kWh, 45.000 € → 386 € Entnahme und 360 € Bemessung je Monat. SKR03 und SKR04, Ist und Soll.
 */
describe.skipIf(!testDatabaseUrl)("Batterieabschlag (Postgres)", () => {
  let assets: typeof import("./assets.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let sql: postgres.Sql;
  const actor = "batterie-test";

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate asset_depreciations, assets, allocations, bank_transactions, bank_imports, bank_accounts,
      journal_lines, journal_entries, document_amounts, documents, company cascade`;
  });

  const firma = (kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") =>
    sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY')`;

  // März 2018 für 30.000 € netto, linear über 10 Jahre; zum 01.01.2026 übernommen mit 26 Restmonaten zu 250 €
  const zoe = {
    name: "Renault Zoe",
    kind: "kfz" as const,
    method: "linear" as const,
    acquisitionDate: "2018-03-15",
    cost: 3_000_000,
    usefulLifeMonths: 120,
    openingDate: "2026-01-01",
    openingBookValue: 650_000,
    disposalDate: null,
    note: "",
  };
  const beispiel1 = { listPrice: 4_500_000, drive: "elektro" as const, rate: 100 as const, vat: true };
  const batterie = { capacity: 25_400, firstRegistrationYear: 2018 };

  it.each([
    ["SKR03", "ist", { privat: "1800", mitUst: "8921", ohneUst: "8924", ust: "1776" }],
    ["SKR04", "soll", { privat: "2100", mitUst: "4645", ohneUst: "4639", ust: "3806" }],
  ] as const)("%s, %s: Voranmeldung, EÜR, Buchung je Monat und Abgleich mit der geminderten Entnahme", async (kr, versteuerung, k) => {
    await firma(kr, versteuerung);
    const car = await assets.createAsset(actor, { ...zoe, privateUse: { ...beispiel1, battery: batterie } });
    expect(car.privateUse).toHaveProperty("battery", batterie);

    // Umsatzsteuer vom vollen Listenpreis: 0,8 % von 45.000 €
    expect(await figures.computeVatFigures({ year: 2026, month: 10 })).toMatchObject({ kz81: 36_000, tax81: 6_840 });
    const euer = await reports.euerForYear(2026);
    const amount = (key: string) => euer.einnahmen.find((l) => l.key === key)?.amount ?? 0;
    expect([amount("privateKfz"), amount("ustEntnahmen")]).toEqual([12 * 38_600, 12 * 6_840]);

    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    const oktober = await sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${car.id} and e.description like 'Privatnutzung 10/2026%' order by l.debit desc, l.credit desc`;
    expect(oktober.map((r) => ({ ...r }))).toEqual([
      { account: k.privat, debit: 45_440, credit: 0 },
      { account: k.mitUst, debit: 0, credit: 36_000 },
      { account: k.ust, debit: 0, credit: 6_840 },
      { account: k.ohneUst, debit: 0, credit: 2_600 },
    ]);
    const [row] = await sql`select private_use, private_use_vat from asset_depreciations where asset_id = ${car.id} and year = 2026`;
    expect(row).toMatchObject({ private_use: 12 * 38_600, private_use_vat: 12 * 6_840 });
    const { zeilen } = await abgleich.euerAbgleich(2026);
    expect(zeilen.find((z) => z.posten === "Private Kfz-Nutzung")).toMatchObject({ journal: 12 * 38_600, quelle: 12 * 38_600 });
    expect(abgleich.abweichungen(zeilen)).toEqual([]);
  });

  it("gebuchte Jahre bleiben: nach der ersten Buchung lässt sich die Kapazität nicht nachtragen", async () => {
    await firma("SKR03", "ist");
    const car = await assets.createAsset(actor, { ...zoe, privateUse: beispiel1 });
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    await expect(assets.updateAsset(actor, car.id, { name: car.name, privateUse: { ...beispiel1, battery: batterie } })).rejects.toThrow(
      "Für die Anlage ist schon gebucht; die Privatnutzung lässt sich nicht mehr ändern.",
    );
    // Dieselbe Privatnutzung ohne Kapazität geht weiter durch, etwa beim Umbenennen
    await assets.updateAsset(actor, car.id, { name: "Zoe", privateUse: beispiel1 });
    const [row] = await sql`select private_use from asset_depreciations where asset_id = ${car.id} and year = 2026`;
    expect(row).toMatchObject({ private_use: 12 * 45_000 });
  });

  it("ändert die Kapazität vor der ersten Buchung und lehnt sie ab, wo der Abschlag nicht gilt", async () => {
    await firma("SKR04", "ist");
    await expect(assets.createAsset(actor, { ...zoe, privateUse: { ...beispiel1, rate: 50, battery: batterie } })).rejects.toThrow(
      "Batterieabschlag nur mit 1 % für Elektroautos, angeschafft vor 2019, und Plug-in-Hybride, angeschafft vor 2023.",
    );
    const car = await assets.createAsset(actor, { ...zoe, privateUse: beispiel1 });
    const gebraucht = { capacity: 25_400, firstRegistrationYear: 2015 };
    const geaendert = await assets.updateAsset(actor, car.id, { name: car.name, privateUse: { ...beispiel1, battery: gebraucht } });
    expect(geaendert.privateUse).toHaveProperty("battery", gebraucht);
    // Das Anschaffungsdatum zieht den Abschlag nicht still mit: Ab 2019 fällt ein Elektroauto immer unter einen Bruchteil
    // (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 2 bis 4 EStG), ab 2023 gilt der Abschlag für keinen Antrieb mehr
    for (const acquisitionDate of ["2019-03-15", "2023-03-15"]) {
      await expect(assets.updateAsset(actor, car.id, { name: car.name, acquisitionDate })).rejects.toThrow("Batterieabschlag nur mit 1 %");
    }
    expect((await assets.listAssets(2026)).find((a) => a.id === car.id)?.privateUseYear).toMatchObject({ withdrawal: 12 * 36_000 });
  });
});

describe("assetInputSchema: Batterie", () => {
  const eingabe = {
    name: "Renault Zoe",
    kind: "kfz",
    method: "linear",
    acquisitionDate: "2018-03-15",
    cost: 3_000_000,
    usefulLifeMonths: 120,
    openingDate: "2026-01-01",
    openingBookValue: 650_000,
    disposalDate: null,
    note: "",
  };
  const mit = (battery: unknown) => ({ ...eingabe, privateUse: { listPrice: 4_500_000, drive: "elektro", rate: 100, vat: true, battery } });

  it("behält Kapazität in Wh und Jahr der Erstzulassung", () => {
    expect(assetInputSchema.parse(mit({ capacity: 25_400, firstRegistrationYear: 2018 })).privateUse).toHaveProperty("battery", {
      capacity: 25_400,
      firstRegistrationYear: 2018,
    });
    const ohne = { ...eingabe, privateUse: { listPrice: 4_500_000, drive: "elektro", rate: 100, vat: true } };
    expect(assetInputSchema.parse(ohne).privateUse).not.toHaveProperty("battery");
  });

  it("lehnt Kommazahlen, leere Batterien und eine Erstzulassung ab 2023 ab", () => {
    for (const battery of [
      { capacity: 25.4, firstRegistrationYear: 2018 },
      { capacity: 0, firstRegistrationYear: 2018 },
      { capacity: 25_400, firstRegistrationYear: 2023 },
      { capacity: 25_400 },
    ]) {
      expect(assetInputSchema.safeParse(mit(battery)).success).toBe(false);
    }
  });
});
