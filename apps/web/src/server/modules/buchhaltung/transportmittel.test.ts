import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Anlagenart „Sonstige Transportmittel“ (Roadmap Platz 1, #312) mit Postgres: Zugang über einen Beleg, AfA nach der
 * Nutzungsdauer des Wirtschaftsguts, Verkauf (Abgang mit Restbuchwert, Erlös als Rechnung), EÜR und Anlage AVEÜR,
 * Abgleich. DATEV-Kontenrahmen 2026: SKR03 0380, SKR04 0560; AfA 4832/6222. SKR03 und SKR04, Ist und Soll.
 */

describe.skipIf(!testDatabaseUrl)("Sonstige Transportmittel (Postgres)", () => {
  let assets: typeof import("./assets.ts");
  let auswertung: typeof import("./assets-auswertung.ts");
  let documents: typeof import("../belege/documents.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let annual: typeof import("../jahreserklaerung/annual.ts");
  let figures: typeof import("../umsatzsteuer/vat-figures.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let fileSeq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("./assets.ts");
    auswertung = await import("./assets-auswertung.ts");
    documents = await import("../belege/documents.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    annual = await import("../jahreserklaerung/annual.ts");
    figures = await import("../umsatzsteuer/vat-figures.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Mit dem Änderungsprotokoll, aus dem Haben den Verlauf des Kleinunternehmers liest; sonst wirkt er in den nächsten Test */
  async function leerenAlles() {
    await leeren(sql)`truncate asset_depreciations, assets, document_cancellations, write_offs, allocations, bank_transactions, bank_imports,
      bank_accounts, journal_lines, journal_entries, document_splits, document_amounts, documents, vat_returns, year_closings, company, seals,
      audit_log, audit_chain cascade`;
  }

  async function reset(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leerenAlles();
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY')`;
  }

  /** Kauf eines Anhängers: 6.600 € netto + 19 %, privat bezahlt (Abfluss am Belegdatum) */
  async function kauf(method: "linear" | "elektro" = "linear") {
    fileSeq++;
    const { id } = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, fileSeq % 256, 3, 80]),
      filename: `anhaenger-${fileSeq}.jpg`,
    });
    await documents.updateDocument(actor, id, {
      supplierName: "Anhänger Center",
      supplierUstId: "",
      invoiceNumber: `AH-${fileSeq}`,
      documentDate: "2026-04-10",
      dueDate: null,
      category: "anlage",
      payment: "privat",
      note: "",
      reverseCharge: null,
      amounts: [{ taxRate: 1900, net: 6_600_00, tax: 1_254_00 }],
      // AfA-Tabelle für allgemein verwendbare Anlagegüter: Anhänger 11 Jahre
      asset: { name: "Kofferanhänger", kind: "transport", method, usefulLifeMonths: method === "linear" ? 132 : null },
    } as Parameters<typeof documents.updateDocument>[2]);
    return id;
  }

  const linesOf = async (sourceId: string) =>
    (
      await sql`select e.date::text as date, l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${sourceId} order by e.date, e.created_at, l.debit desc, l.credit desc`
    ).map((r) => ({ ...r }));

  it.each([
    ["SKR03", "ist", { anlage: "0380", afa: "4832", vorsteuer: "1576", einlage: "1890", restbuchwert: "2310" }],
    ["SKR04", "soll", { anlage: "0560", afa: "6222", vorsteuer: "1406", einlage: "2180", restbuchwert: "6895" }],
  ] as const)("%s, %s: Zugang, AfA nach Nutzungsdauer, Verkauf mit Restbuchwert", async (kr, versteuerung, k) => {
    await reset(kr, versteuerung);
    const id = await kauf();
    await documents.bookDocument(actor, id);
    expect(await linesOf(id)).toEqual([
      { date: "2026-04-10", account: k.anlage, debit: 6_600_00, credit: 0 },
      { date: "2026-04-10", account: k.vorsteuer, debit: 1_254_00, credit: 0 },
      { date: "2026-04-10", account: k.einlage, debit: 0, credit: 7_854_00 },
    ]);
    expect((await figures.computeVatFigures({ year: 2026, month: 4 })).kz66).toBe(1_254_00);

    // AfA 2026: April bis Dezember, 9 von 132 Monaten = 450 €
    const [asset] = (await assets.listAssets(2026)).filter((a) => a.documentId === id);
    expect(asset).toMatchObject({ kind: "transport", account: k.anlage, year: { depreciation: 450_00, closing: 6_150_00 } });
    await assets.bookDepreciation(actor, 2026, "2026-12-05");
    expect((await linesOf(asset!.id)).filter((l) => l.date === "2026-12-31")).toEqual([
      { date: "2026-12-31", account: k.afa, debit: 450_00, credit: 0 },
      { date: "2026-12-31", account: k.anlage, debit: 0, credit: 450_00 },
    ]);
    const euer = await reports.euerForYear(2026);
    expect(euer.ausgaben.find((l) => l.key === "afa")?.amount).toBe(450_00);
    expect(euer.ausgaben.find((l) => l.key === "vorsteuer")?.amount).toBe(1_254_00);
    // Anlage AVEÜR: bei den übrigen beweglichen Wirtschaftsgütern, nicht bei den Kfz
    const { anlagen } = await annual.euerYear(2026);
    expect(anlagen).toMatchObject([{ gruppe: "andere", bezeichnung: "Kofferanhänger", anschaffungskosten: 6_600_00, afa: 450_00 }]);
    expect(anlagen[0]).not.toHaveProperty("elektro");
    expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);

    // Verkauf Ende Juni 2027: AfA Januar bis Juni (300 €), Rest als Restbuchwert; der Erlös ist eine normale Rechnung
    await assets.updateAsset(actor, asset!.id, { name: "Kofferanhänger", disposalDate: "2027-06-30" });
    await assets.bookDepreciation(actor, 2027, "2028-01-10");
    expect((await linesOf(asset!.id)).filter((l) => l.date === "2027-06-30")).toEqual([
      { date: "2027-06-30", account: k.restbuchwert, debit: 5_850_00, credit: 0 },
      { date: "2027-06-30", account: k.afa, debit: 300_00, credit: 0 },
      { date: "2027-06-30", account: k.anlage, debit: 0, credit: 5_850_00 },
      { date: "2027-06-30", account: k.anlage, debit: 0, credit: 300_00 },
    ]);
    const euer2027 = await reports.euerForYear(2027);
    expect(euer2027.ausgaben.find((l) => l.key === "restbuchwert")?.amount).toBe(5_850_00);
    expect(abgleich.abweichungen((await abgleich.euerAbgleich(2027)).zeilen)).toEqual([]);
  });

  it("ohne die Pkw-Regeln: keine Elektro-AfA, keine Privatnutzung nach der Listenpreismethode", async () => {
    await reset("SKR03", "ist");
    await expect(documents.bookDocument(actor, await kauf("elektro"))).rejects.toThrow("nur für Fahrzeuge");
    await expect(
      assets.createAsset(actor, {
        name: "Lastenrad",
        kind: "transport",
        method: "linear",
        acquisitionDate: "2025-05-02",
        cost: 4_000_00,
        usefulLifeMonths: 84,
        openingDate: "2026-01-01",
        openingBookValue: 3_000_00,
        disposalDate: null,
        note: "",
        privateUse: { listPrice: 4_000_00, drive: "elektro", rate: 25, vat: true },
      }),
    ).rejects.toThrow("nur für Fahrzeuge");
  });

  /*
   * Fahrrad und E-Bike (#530): keine Entnahme für die Einkommensteuer (§ 6 Abs. 1 Nr. 4 Satz 6 EStG), Umsatzsteuer nach
   * der 1-%-Regelung (UStAE 15.24 Abs. 2). Beispiel aus dem Issue: Preisempfehlung 4.080 €, je Monat 32 € in Kz 81 und
   * 6,08 € Umsatzsteuer. Bis Juni 2025 Kleinunternehmer (Regelbesteuerung ab 01.07.2025), die AfA endet im April 2025.
   */
  const fahrrad = { vehicle: "fahrrad", listPrice: 4_080_00, vat: true, withCostDeduction: true } as const;
  const eBike = {
    name: "E-Bike Pendelrad",
    kind: "transport",
    method: "linear",
    acquisitionDate: "2018-05-15",
    cost: 3_428_57,
    usefulLifeMonths: 84,
    openingDate: "2025-01-01",
    openingBookValue: 163_27,
    disposalDate: null,
    note: "",
    privateUse: fahrrad,
  } as const;

  async function kleinunternehmerBisJuni2025(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leerenAlles();
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland, kleinunternehmer)
      values (1, 'Testfirma', ${versteuerung}, ${kontenrahmen}, 'BY', true)`;
    await sql`update company set kleinunternehmer = false, regelbesteuerung_ab = '2025-07-01'`;
  }

  it.each([
    ["SKR03", "ist", { privat: "1800", ust: "1776" }],
    ["SKR04", "soll", { privat: "2100", ust: "3806" }],
  ] as const)(
    "Fahrrad, %s, %s: Umsatzsteuer ohne Entnahme, auch im Jahr ohne AfA (#530)",
    async (kr, versteuerung, k) => {
      await kleinunternehmerBisJuni2025(kr, versteuerung);
      const bike = await assets.createAsset(actor, eBike);
      expect(bike.privateUse).toEqual(fahrrad);

      // Voranmeldung: als Kleinunternehmer nichts, danach je Monat 32 € in Kz 81, auch bei Ist-Versteuerung
      const entnahmen = async (month: number) =>
        (await figures.computeVatFigures({ year: 2025, month })).revenue.filter((r) => r.type === "entnahme").map(({ base, tax }) => ({ base, tax }));
      expect(await entnahmen(6)).toEqual([]);
      expect(await entnahmen(7)).toEqual([{ base: 32_00, tax: 6_08 }]);
      expect(await figures.computeVatFigures({ year: 2025, month: 7 })).toMatchObject({ kz81: 32_00, tax81: 6_08 });

      // EÜR: keine private Kfz-Nutzung, die Umsatzsteuer unter den unentgeltlichen Wertabgaben
      const einnahme = async (year: number, key: string) => (await reports.euerForYear(year)).einnahmen.find((l) => l.key === key)?.amount ?? 0;
      expect(await einnahme(2025, "privateKfz")).toBe(0);
      expect(await einnahme(2025, "ustEntnahmen")).toBe(6 * 6_08);

      await assets.bookDepreciation(actor, 2025, "2025-12-15");
      const privatnutzung = await sql`select e.date::text as date, l.account, l.debit, l.credit from journal_lines l
      join journal_entries e on e.id = l.entry_id where e.source_id = ${bike.id} and e.description like 'Privatnutzung%'
      order by e.date, l.debit desc`;
      expect(privatnutzung.slice(0, 2).map((r) => ({ ...r }))).toEqual([
        { date: "2025-07-31", account: k.privat, debit: 6_08, credit: 0 },
        { date: "2025-07-31", account: k.ust, debit: 0, credit: 6_08 },
      ]);
      expect(privatnutzung).toHaveLength(12);
      expect(await sql`select private_use, private_use_vat from asset_depreciations where asset_id = ${bike.id}`).toEqual([
        { private_use: 0, private_use_vat: 6 * 6_08 },
      ]);
      expect(await einnahme(2025, "privateKfz")).toBe(0);
      expect(await einnahme(2025, "ustEntnahmen")).toBe(6 * 6_08);
      expect(abgleich.abweichungen((await abgleich.euerAbgleich(2025)).zeilen)).toEqual([]);
      for (const month of [6, 7, 12]) expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2025, month })).zeilen)).toEqual([]);

      // 2026 ohne AfA: Die Umsatzsteuer ist trotzdem zu buchen, bis dahin wartet der Abgleich
      const [im2026] = await assets.listAssets(2026);
      expect(im2026).toMatchObject({ year: null, pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 6_08 } });
      expect((await abgleich.euerAbgleich(2026)).hinweise).toEqual([
        "AfA 2026 ist für eine Anlage noch nicht gebucht; AfA und Privatnutzung werden danach abgeglichen.",
      ]);
      await assets.bookDepreciation(actor, 2026, "2026-12-15");
      expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);
      for (const month of [1, 12]) expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month })).zeilen)).toEqual([]);
      expect(await sql`select private_use, private_use_vat from asset_depreciations where asset_id = ${bike.id} and year = 2026`).toEqual([
        { private_use: 0, private_use_vat: 12 * 6_08 },
      ]);
      // Ist schon gebucht, bleibt die Privatnutzung, wie sie ist
      await expect(assets.updateAsset(actor, bike.id, { name: "E-Bike", privateUse: { ...fahrrad, withCostDeduction: false } })).rejects.toThrow(
        "Privatnutzung lässt sich nicht mehr ändern",
      );
      // Bezeichnung und Notiz bleiben änderbar: Das Formular schickt dabei die gebuchte Privatnutzung unverändert mit (#3161)
      const gespeichert = await assets.updateAsset(actor, bike.id, { ...eBike, name: "E-Bike", note: "Neuer Sattel", privateUse: fahrrad });
      expect(gespeichert).toMatchObject({ name: "E-Bike", note: "Neuer Sattel", privateUse: fahrrad });
    },
    60_000,
  );

  it("Fahrrad als GWG: im Jahr danach keine AfA, aber Umsatzsteuer auf die Privatnutzung (#530)", async () => {
    await reset("SKR03", "soll");
    // Preisempfehlung 833 €, abgerundet 800 €: 0,8 % = 6,40 € Bemessung, 1,22 € Umsatzsteuer je Monat
    const bike = await assets.createAsset(actor, {
      ...eBike,
      name: "Lastenrad",
      method: "gwg",
      acquisitionDate: "2025-03-10",
      cost: 699_00,
      usefulLifeMonths: null,
      // Übernommen am Kauftag, wie eine Anlage, die nicht aus einem Beleg kommt
      openingDate: "2025-03-10",
      openingBookValue: 699_00,
      privateUse: { ...fahrrad, listPrice: 833_00 },
    });
    expect((await auswertung.privateUseForMonth(2025, 3)).map(({ base, tax }) => ({ base, tax }))).toEqual([{ base: 6_40, tax: 1_22 }]);
    await assets.bookDepreciation(actor, 2025, "2025-12-15");

    const [im2026] = await assets.listAssets(2026);
    expect(im2026).toMatchObject({ year: null, pending: true, privateUseYear: { withdrawal: 0, vat: 12 * 1_22 } });
    await assets.bookDepreciation(actor, 2026, "2026-12-15");
    expect(await sql`select year, depreciation, private_use, private_use_vat from asset_depreciations where asset_id = ${bike.id} order by year`).toEqual([
      // März bis Dezember 2025: zehn Monate
      { year: 2025, depreciation: 699_00, private_use: 0, private_use_vat: 10 * 1_22 },
      { year: 2026, depreciation: 0, private_use: 0, private_use_vat: 12 * 1_22 },
    ]);
    expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);
    for (const month of [3, 12]) expect(abgleich.abweichungen((await abgleich.vatAbgleich({ year: 2026, month })).zeilen)).toEqual([]);
  }, 60_000);

  it("Fahrrad nur unter „Sonstige Transportmittel“, auf dem Server und in der Datenbank (#530)", async () => {
    await reset("SKR03", "soll");
    await expect(assets.createAsset(actor, { ...eBike, kind: "kfz" })).rejects.toThrow("Fahrräder");
    await expect(assets.createAsset(actor, { ...eBike, kind: "sonstiges" })).rejects.toThrow("Fahrräder");
    // Ohne Abschlag: 40 € Bemessung und 7,60 € Umsatzsteuer
    const bike = await assets.createAsset(actor, { ...eBike, privateUse: { ...fahrrad, withCostDeduction: false } });
    expect((await auswertung.privateUseForMonth(2026, 3)).map(({ base, tax }) => ({ base, tax }))).toEqual([{ base: 40_00, tax: 7_60 }]);
    // Vor der ersten Buchung lässt sich die Privatnutzung ändern
    const geaendert = await assets.updateAsset(actor, bike.id, { name: eBike.name, privateUse: fahrrad });
    expect(geaendert.privateUse).toEqual(fahrrad);

    const car = await assets.createAsset(actor, {
      ...eBike,
      name: "Firmenwagen",
      kind: "kfz",
      privateUse: { listPrice: 4_000_000, drive: "verbrenner", rate: 100, vat: true },
    });
    await expect(sql`update assets set private_use = ${JSON.stringify(fahrrad)}::jsonb where id = ${car.id}`).rejects.toThrow("assets_private_use");
    await expect(sql`update assets set kind = 'kfz' where id = ${bike.id}`).rejects.toThrow("assets_private_use");
    await expect(
      sql`update assets set private_use = ${JSON.stringify({ listPrice: 4_000_000, drive: "verbrenner", rate: 100, vat: true })}::jsonb where id = ${bike.id}`,
    ).rejects.toThrow("assets_private_use");
  });
});
