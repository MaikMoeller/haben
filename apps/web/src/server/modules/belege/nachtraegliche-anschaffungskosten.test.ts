import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { DocumentInput } from "./beleg-schema.ts";

/*
 * Nachträgliche Anschaffungskosten (#3938): Ein späterer Beleg erhöht die Kosten einer vorhandenen Anlage. Gebuchte AfA
 * bleibt, der Plan geht auf den Cent auf, Anlagekonto und Verzeichnis stimmen überein. Den Rechenweg prüft
 * packages/core/src/afa-nachtrag.test.ts.
 */

type Angaben = NonNullable<DocumentInput["asset"]>;
type Position = NonNullable<DocumentInput["positions"]>[number];

const AUTOMAT: Angaben = { name: "Kaffeeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60 };
const GWG: Angaben = { name: "Kartenleser", kind: "sonstiges", method: "gwg", usefulLifeMonths: null };
const SAMMEL: Angaben = { ...GWG, method: "sammelposten" };
const SPAETER = "2032-01-01";

describe.skipIf(!testDatabaseUrl)("Nachträgliche Anschaffungskosten (Postgres, #3938)", () => {
  let sql: postgres.Sql;
  let documents: typeof import("./documents.ts");
  let vorschau: typeof import("./buchungsvorschau.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let sonstiges: typeof import("../buchhaltung/iab.ts");
  let exporte: typeof import("../archiv/export-bookings.ts");
  let ebilanz: typeof import("../jahreserklaerung/ebilanz.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let suche: typeof import("../buchhaltung/search.ts");
  let figuren: typeof import("../jahreserklaerung/euer-figuren.ts");
  const actor = "nachtrag";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    vorschau = await import("./buchungsvorschau.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    sonstiges = await import("../buchhaltung/iab.ts");
    exporte = await import("../archiv/export-bookings.ts");
    ebilanz = await import("../jahreserklaerung/ebilanz.ts");
    stammdaten = await import("../stammdaten/index.ts");
    suche = await import("../buchhaltung/search.ts");
    figuren = await import("../jahreserklaerung/euer-figuren.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04" = "SKR03", { kleinunternehmer = false, art = "ist", rechtsform = "einzelunternehmen" } = {}) {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, bank_transactions, bank_imports, bank_accounts,
      cash_entries, iab_zuordnungen, iab_abzuege, asset_additions, asset_depreciations, assets, journal_lines, journal_entries, document_splits,
      document_amounts, documents, cost_centers, betriebe, year_closings, company cascade`;
    await sql`insert into company(id,name,strasse,plz,ort,email,steuernummer,bundesland,versteuerung,kontenrahmen,kleinunternehmer,rechtsform)
      values(1,'Testfirma','Testweg 1','93047','Regensburg','test@example.com','198/113/10010','BY',${art},${kontenrahmen},${kleinunternehmer},${rechtsform})`;
  }

  const position = (net: number, assetNumber: number | null = null, rest: Partial<Position> = {}): Position => ({
    category: "anlage",
    taxRate: 1900 as Position["taxRate"],
    net: net as Position["net"],
    description: "",
    assetNumber,
    ...rest,
  });

  const eingabe = (datum: string, positions: Position[], asset: Angaben, weitere: Partial<DocumentInput> = {}): DocumentInput => ({
    ...{ supplierName: "Automaten GmbH", supplierUstId: "", invoiceNumber: `N-${++seq}`, documentDate: datum, dueDate: null, payment: "bank", note: "" },
    ...{ asset, amounts: [], positions },
    ...weitere,
  });

  async function entwurf(input: DocumentInput) {
    const { id } = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seq % 256, seq >> 8, 38]),
      filename: `nachtrag-${seq}.jpg`,
    });
    await documents.updateDocument(actor, id, input);
    return id;
  }

  async function gebucht(datum: string, net: number, asset: Angaben, weitere: Partial<DocumentInput> = {}) {
    const id = await entwurf(eingabe(datum, [position(net)], asset, weitere));
    await documents.bookDocument(actor, id);
    return id;
  }

  /** Eine Anlage per Beleg vom 10.07.2025 */
  async function anlage(net = 300_000, asset = AUTOMAT, datum = "2025-07-10") {
    const documentId = await gebucht(datum, net, asset);
    const [row] = await sql<{ id: string }[]>`select id from assets where document_id = ${documentId}`;
    return { id: row!.id, documentId };
  }
  /** Angaben, wie sie das Formular für eine vorhandene Anlage schickt; Art und Methode kommen vom Server */
  const zu = (assetId: string): Angaben => ({ name: "egal", kind: "edv", method: "digital", usefulLifeMonths: null, assetId });

  const saldo = async (konto: string, bis: string) =>
    (
      await sql<{ s: number }[]>`select coalesce(sum(l.debit - l.credit), 0)::int as s from journal_lines l join journal_entries e on e.id = l.entry_id
        where l.account = ${konto} and e.date <= ${bis}`
    )[0]!.s;
  const zeileIm = async (id: string, jahr: number) => (await buchhaltung.listAssets(jahr)).find((a) => a.id === id)!;

  it.each([
    ["SKR03", "0490", "1576", "ist", "einzelunternehmen"],
    ["SKR04", "0690", "1406", "soll", "gmbh"],
  ] as const)("%s: höhere Kosten, frühere AfA unverändert, Konto und Verzeichnis gleich bis 0", async (kontenrahmen, konto, vorsteuer, art, rechtsform) => {
    await reset(kontenrahmen, { art, rechtsform });
    const erste = await anlage();
    await buchhaltung.bookDepreciation(actor, 2025, SPAETER);
    const vorher = await sql`select * from asset_depreciations`;
    const spaetere = await gebucht("2026-11-12", 60_000, zu(erste.id));

    expect(
      await sql`select l.account, l.debit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${spaetere} and l.debit > 0 order by l.account`,
    ).toEqual(
      [
        { account: konto, debit: 60_000 },
        { account: vorsteuer, debit: 11_400 },
      ].sort((a, b) => a.account.localeCompare(b.account)),
    );
    expect(await sql`select count(*)::int as n from assets`).toEqual([{ n: 1 }]);
    const detail = (await buchhaltung.getAsset(erste.id))!;
    expect(detail.asset.documentId).toBe(erste.documentId);
    expect(detail.asset.additions).toMatchObject([{ documentId: spaetere, date: "2026-11-12", amount: 60_000 }]);
    expect(await buchhaltung.assetsOfDocument(spaetere)).toEqual([{ id: erste.id, name: "Kaffeeautomat" }]);
    expect(detail.schedule.map((r) => r.depreciation)).toEqual([30_000, 73_333, 73_334, 73_333, 73_333, 36_667]);
    expect(await sql`select * from asset_depreciations`).toEqual(vorher);

    for (let jahr = 2026; jahr <= 2030; jahr++) {
      await buchhaltung.bookDepreciation(actor, jahr, SPAETER);
      expect((await zeileIm(erste.id, jahr)).closing).toBe(await saldo(konto, `${jahr}-12-31`));
    }
    expect(await saldo(konto, SPAETER)).toBe(0);
    expect((await zeileIm(erste.id, 2025)).anschaffungskosten).toBe(300_000);
    expect((await zeileIm(erste.id, 2026)).anschaffungskosten).toBe(360_000);
  });

  it("Jahresexport: Kosten bis zum Jahr und die Belege der nachträglichen", async () => {
    await reset();
    const { id } = await anlage();
    const spaetere = await gebucht("2026-11-12", 60_000, zu(id));
    const zeile = async (jahr: number) => {
      for await (const datei of exporte.bookingFiles(jahr, false))
        if (datei.path === "anlagen/anlagenverzeichnis.csv")
          return new TextDecoder()
            .decode(datei.content as Uint8Array)
            .trim()
            .split(/\r?\n/)[1]!;
      throw new Error("Anlagenverzeichnis fehlt im Export");
    };
    expect(await zeile(2025)).toContain(";3000,00;");
    expect(await zeile(2025)).not.toContain(spaetere);
    expect(await zeile(2026)).toContain(";3600,00;");
    expect(await zeile(2026)).toContain(spaetere);
  });

  it("eine Position ergänzt die vorhandene Anlage, eine andere wird ein neues Anlagegut", async () => {
    await reset();
    const { id } = await anlage();
    const input = eingabe("2026-03-02", [position(60_000, 1), position(200_000, 2)], zu(id), { furtherAssets: [{ ...AUTOMAT, name: "Wasserspender" }] });
    const beleg = await entwurf(input);
    const geplant = await vorschau.buchungsvorschau(beleg, input);
    if ("problem" in geplant) throw new Error(geplant.problem);
    expect(geplant.buchungen[0]!.zeilen.filter((z) => z.account === "0490").reduce((s, z) => s + z.debit, 0)).toBe(260_000);
    await documents.bookDocument(actor, beleg);
    expect(await sql`select name, cost, document_asset_number from assets where document_id = ${beleg}`).toEqual([
      { name: "Wasserspender", cost: 200_000, document_asset_number: 2 },
    ]);
    expect(await sql`select asset_id, amount, document_asset_number from asset_additions`).toEqual([
      { asset_id: id, amount: 60_000, document_asset_number: 1 },
    ]);
    expect((await buchhaltung.assetsOfDocument(beleg)).map((a) => a.name)).toEqual(["Kaffeeautomat", "Wasserspender"]);
  });

  it("nimmt Art und Methode beim Buchen von der Anlage, auch wenn sie sich seit dem Speichern geändert haben", async () => {
    await reset();
    const { id } = await anlage();
    const beleg = await entwurf(eingabe("2026-03-02", [position(60_000)], zu(id)));
    expect(await sql`select asset from documents where id = ${beleg}`).toEqual([{ asset: { ...AUTOMAT, assetId: id } }]);
    await buchhaltung.updateAsset(actor, id, { name: "Siebträger", usefulLifeMonths: 72 });
    await documents.bookDocument(actor, beleg);
    expect(await sql`select asset from documents where id = ${beleg}`).toEqual([
      { asset: { ...AUTOMAT, name: "Siebträger", usefulLifeMonths: 72, assetId: id } },
    ]);
  });

  it("Kleinunternehmer: die Umsatzsteuer gehört zu den nachträglichen Kosten", async () => {
    await reset("SKR03", { kleinunternehmer: true });
    const { id } = await anlage();
    await gebucht("2026-03-02", 60_000, zu(id));
    expect(await sql`select amount from asset_additions`).toEqual([{ amount: 71_400 }]);
    expect(await saldo("0490", "2026-12-31")).toBe(357_000 + 71_400);
  });

  it("ein Jahr mit gebuchter AfA nimmt keine Kosten mehr an, in der App und in der Datenbank", async () => {
    await reset();
    const { id, documentId } = await anlage();
    await buchhaltung.bookDepreciation(actor, 2025, SPAETER);
    const beleg = await entwurf(eingabe("2025-12-30", [position(60_000)], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/Für 2025 ist die AfA schon gebucht/);
    const direkt = (datum: string) =>
      sql`insert into asset_additions(asset_id, document_id, document_asset_number, date, amount) values(${id}, ${documentId}, 9, ${datum}, 1)`;
    await expect(direkt("2025-12-31")).rejects.toThrow(/AfA schon gebucht/);
    await direkt("2026-01-01");
    await expect(sql`update asset_additions set amount = 2`).rejects.toThrow();
    await expect(sql`delete from asset_additions`).rejects.toThrow();
  });

  it.each([
    ["GWG", GWG, 70_000, 10_001, /800 €/],
    ["Sammelposten", SAMMEL, 90_000, 10_001, /1\.000 €/],
  ] as const)("%s: Im Anschaffungsjahr zählt die Summe für die Grenze, später nicht", async (_name, angaben, kosten, zuViel, meldung) => {
    await reset();
    const { id } = await anlage(kosten, angaben);
    const beleg = await entwurf(eingabe("2025-12-30", [position(zuViel)], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(meldung);
    await gebucht("2025-12-30", 10_000, zu(id));
    await gebucht("2026-05-01", 200_000, zu(id));
    const konto = angaben.method === "gwg" ? "0480" : "0485";
    for (const jahr of [2025, 2026, 2027, 2028, 2029, 2030]) {
      const { pending, closing } = await zeileIm(id, jahr);
      if (pending) await buchhaltung.bookDepreciation(actor, jahr, SPAETER);
      expect(closing).toBe(await saldo(konto, `${jahr}-12-31`));
    }
    expect(await saldo(konto, SPAETER)).toBe(0);
  });

  it("Anlage EÜR: AfA des Plans, in der AVEÜR die erhöhten Kosten; der Sammelposten steht je Jahr der Kosten", async () => {
    await reset();
    const linear = await anlage();
    const sammel = await anlage(70_000, SAMMEL, "2025-03-01");
    await gebucht("2026-11-12", 60_000, zu(linear.id));
    await gebucht("2026-05-01", 50_000, zu(sammel.id));
    expect(await buchhaltung.depreciationForEuer(2026)).toMatchObject({ afa: 73_333, sammelposten: 24_000 });
    const aveuer = figuren.aveuerAnlagen(await buchhaltung.listAssets(2026));
    expect(aveuer).toMatchObject([
      { gruppe: "sammelposten", anschaffung: "2025-03-01", anschaffungskosten: 70_000, buchwertBeginn: 56_000, afa: 14_000, buchwertEnde: 42_000 },
      { gruppe: "sammelposten", anschaffung: "2026-05-01", anschaffungskosten: 50_000, buchwertBeginn: 50_000, afa: 10_000, buchwertEnde: 40_000 },
      { gruppe: "andere", anschaffungskosten: 360_000, buchwertBeginn: 330_000, afa: 73_333, buchwertEnde: 256_667 },
    ]);
  });

  it("GmbH: Der Anlagenspiegel der E-Bilanz zeigt die Kosten als Zugang ihres Jahres; die Suche nennt die Summe", async () => {
    await reset("SKR04", { art: "soll", rechtsform: "gmbh" });
    const { id } = await anlage();
    await gebucht("2026-11-12", 60_000, zu(id));
    const spiegel = async (jahr: number) => (await ebilanz.ebilanzDaten(jahr, await stammdaten.loadCompany())).daten.anlagen;
    expect(await spiegel(2025)).toMatchObject([{ akAnfang: 0, zugaenge: 300_000, afaAnfang: 0, afaJahr: 30_000 }]);
    expect(await spiegel(2026)).toMatchObject([{ akAnfang: 300_000, zugaenge: 60_000, afaAnfang: 30_000, afaJahr: 73_333 }]);
    expect(await spiegel(2027)).toMatchObject([{ akAnfang: 360_000, zugaenge: 0, afaAnfang: 103_333, afaJahr: 73_334 }]);
    const { assets } = await suche.searchBuchhaltung("Kaffeeautomat", ["assets"]);
    expect(assets!.hits).toMatchObject([{ id, cost: 360_000 }]);
  });

  it("E-Bilanz bei Wirtschaftsjahr ab Juli: Anschaffung und nachträgliche Kosten sind Zugang ihres Wirtschaftsjahres", async () => {
    await reset("SKR04", { art: "soll", rechtsform: "gmbh" });
    await sql`update company set wirtschaftsjahr_beginn = 7`;
    const { id } = await anlage(300_000, AUTOMAT, "2026-08-10");
    await gebucht("2027-09-01", 60_000, zu(id));
    const spiegel = async (jahr: number) => (await ebilanz.ebilanzDaten(jahr, await stammdaten.loadCompany())).daten.anlagen;
    expect(await spiegel(2027)).toMatchObject([{ akAnfang: 0, zugaenge: 300_000, afaAnfang: 0, afaJahr: 55_000 }]);
    // (2.450 € + 600 €) × 12 / 49 Monate
    expect(await spiegel(2028)).toMatchObject([{ akAnfang: 300_000, zugaenge: 60_000, afaAnfang: 55_000, afaJahr: 74_694 }]);
  });

  it("im Jahr der Anschaffung übernommenes GWG: Die Summe zählt für die Grenze", async () => {
    await reset();
    const angaben = { ...GWG, acquisitionDate: "2026-02-01", cost: 70_000, openingDate: "2026-07-01", openingBookValue: 0, disposalDate: null, note: "" };
    const { id } = await buchhaltung.createAsset(actor, buchhaltung.assetInputSchema.parse(angaben));
    const beleg = await entwurf(eingabe("2026-09-01", [position(30_000)], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/800 €/);
    await gebucht("2026-09-01", 10_000, zu(id));
    expect((await zeileIm(id, 2026)).year).toMatchObject({ addition: 10_000, depreciation: 10_000, closing: 0 });
  });

  it("nicht zusammen mit Sonder-AfA oder Investitionsabzugsbetrag, in beiden Richtungen", async () => {
    await reset();
    const { id } = await anlage();
    await buchhaltung.updateAsset(actor, id, { name: "Kaffeeautomat", specialDepreciation: [{ year: 2025, amount: 10_000 }] });
    const beleg = await entwurf(eingabe("2026-03-02", [position(60_000)], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/Sonder-AfA/);
    await buchhaltung.updateAsset(actor, id, { name: "Kaffeeautomat", specialDepreciation: [] });

    const iab = await sonstiges.iabErfassen(actor, { jahr: 2024, betrag: 100_000, art: "altbestand", bestandVollstaendig: true, geprueft: true } as never);
    const zuordnung = { iabId: iab.id, hinzurechnung: 100_000, herabsetzung: 100_000, nutzungBestaetigt: true } as const;
    await sonstiges.iabZuordnen(actor, id, zuordnung);
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/Investitionsabzugsbetrag/);
    await sonstiges.iabZuordnungZuruecknehmen(actor, id, iab.id);
    await documents.bookDocument(actor, beleg);
    await expect(sonstiges.iabZuordnen(actor, id, zuordnung)).rejects.toThrow(/nachträgliche Anschaffungskosten/);
    await expect(buchhaltung.updateAsset(actor, id, { name: "x", specialDepreciation: [{ year: 2025, amount: 10_000 }] })).rejects.toThrow(/Sonder-AfA/);
    await expect(buchhaltung.updateAsset(actor, id, { name: "x", disposalDate: "2026-02-01" })).rejects.toThrow(/nach dem Abgang/);
  });

  it("verlangt die Kostenstelle der Anlage, und je Beleg jede Anlage nur einmal", async () => {
    await reset();
    const [a] = await sql<{ id: string }[]>`insert into cost_centers(dimension,code,name,created_by) values('kost1','100','Halle','test') returning id`;
    const { id } = await anlage();
    const andere = await entwurf(eingabe("2026-03-02", [position(60_000, null, { kost1Id: a!.id })], zu(id)));
    await expect(documents.bookDocument(actor, andere)).rejects.toThrow(/dieselbe Kostenstelle wie die Anlage/);
    const doppelt = await entwurf(eingabe("2026-03-02", [position(60_000, 1), position(1_000, 2)], zu(id), { furtherAssets: [zu(id)] }));
    await expect(documents.bookDocument(actor, doppelt)).rejects.toThrow(/mehrfach gewählt/);
  });

  it("übernommene Anlage: Grundlagen fest und nicht löschbar; eine gelöschte Anlage nimmt keinen Beleg an", async () => {
    await reset();
    const uebernommen = { ...{ name: "Regal", kind: "buero", method: "linear", acquisitionDate: "2024-01-15", cost: 130_000, usefulLifeMonths: 156 } } as const;
    const angaben = { ...uebernommen, openingDate: "2026-01-01", openingBookValue: 110_000, disposalDate: null, note: "" };
    const { id } = await buchhaltung.createAsset(actor, buchhaltung.assetInputSchema.parse(angaben));
    await gebucht("2026-03-02", 22_000, zu(id));
    // (1.100 € + 220 €) × 12 / 132 Monate
    expect((await zeileIm(id, 2026)).year).toMatchObject({ opening: 110_000, addition: 22_000, depreciation: 12_000, closing: 120_000 });
    await expect(buchhaltung.deleteAsset(actor, id)).rejects.toThrow(/gebuchten Beleg/);
    await buchhaltung.updateAsset(actor, id, { name: "Regal", cost: 1, kind: "kfz" } as never);
    expect(await sql`select cost, kind from assets`).toEqual([{ cost: 130_000, kind: "buero" }]);
    await buchhaltung.bookDepreciation(actor, 2026, SPAETER);
    expect(await saldo("0420", "2026-12-31")).toBe(120_000);

    const weg = await buchhaltung.createAsset(actor, buchhaltung.assetInputSchema.parse({ ...angaben, name: "Tisch" }));
    const beleg = await entwurf(eingabe("2027-03-02", [position(1_000)], zu(weg.id)));
    await buchhaltung.deleteAsset(actor, weg.id);
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/gibt es nicht mehr/);
  });
});
