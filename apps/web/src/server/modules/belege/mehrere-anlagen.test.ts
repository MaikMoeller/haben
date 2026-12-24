import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { DocumentInput } from "./beleg-schema.ts";

/*
 * Mehrere Anlagegüter aus einer Eingangsrechnung (#1469): eine Buchung, Vorsteuer einmal, je Gerät eine Anlage mit eigener
 * Art, Methode und Nutzungsdauer, alle mit Bezug zum Beleg. Zubehör gehört zu dem Gerät, dem seine Position zugeordnet ist.
 */

type Asset = NonNullable<DocumentInput["asset"]>;
type Position = NonNullable<DocumentInput["positions"]>[number];

const KALT: Asset = { name: "Kaltgetränkeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60 };
const HEISS: Asset = { name: "Heißgetränkeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 96 };
const LESER: Asset = { name: "Kartenleser", kind: "sonstiges", method: "gwg", usefulLifeMonths: null };

const position = (net: number, assetNumber: number | null, rest: Partial<Position> = {}): Position => ({
  category: "anlage",
  taxRate: 1900 as Position["taxRate"],
  net: net as Position["net"],
  description: "",
  assetNumber,
  ...rest,
});

function dkbCsv(betrag: string) {
  const zeilen = [
    `"Girokonto";"DE12 1203 0000 1234 5678 90"`,
    `""`,
    `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"`,
    `"10.11.26";"10.11.26";"Gebucht";"Testfirma";"Automaten GmbH";"Sammelrechnung";"Ausgang";"DE02100100100006820101";"${betrag}";"";"";""`,
  ];
  return new TextEncoder().encode(`${zeilen.join("\n")}\n`);
}

describe.skipIf(!testDatabaseUrl)("Mehrere Anlagegüter aus einem Beleg (Postgres, #1469)", () => {
  let sql: postgres.Sql;
  let documents: typeof import("./documents.ts");
  let vorschau: typeof import("./buchungsvorschau.ts");
  let assets: typeof import("../buchhaltung/assets.ts");
  let bank: typeof import("../bank/index.ts");
  let reports: typeof import("../auswertungen/reports.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let vorgang: typeof import("../auswertungen/abgleich-vorgang.ts");
  let vat: typeof import("../umsatzsteuer/vat-figures.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  const actor = "mehrere-anlagen";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    vorschau = await import("./buchungsvorschau.ts");
    assets = await import("../buchhaltung/assets.ts");
    bank = await import("../bank/index.ts");
    reports = await import("../auswertungen/reports.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    vorgang = await import("../auswertungen/abgleich-vorgang.ts");
    vat = await import("../umsatzsteuer/vat-figures.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });

  async function reset(kontenrahmen: "SKR03" | "SKR04" = "SKR03", { kleinunternehmer = false, art = "ist", rechtsform = "einzelunternehmen" } = {}) {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, bank_transactions, bank_imports, bank_accounts,
      cash_entries, asset_depreciations, assets, journal_lines, journal_entries, document_splits, document_amounts, documents,
      cost_centers, betriebe, year_closings, company cascade`;
    await sql`insert into company(id,name,strasse,plz,ort,email,steuernummer,bundesland,versteuerung,kontenrahmen,kleinunternehmer,rechtsform)
      values(1,'Testfirma','Testweg 1','93047','Regensburg','test@example.com','198/113/10010','BY',${art},${kontenrahmen},${kleinunternehmer},${rechtsform})`;
  }

  const eingabe = (positions: Position[], weitere: Partial<DocumentInput> = {}): DocumentInput => ({
    supplierName: "Automaten GmbH",
    supplierUstId: "",
    invoiceNumber: `S-${seq}`,
    documentDate: "2026-11-04",
    dueDate: null,
    payment: "bank",
    note: "",
    asset: KALT,
    furtherAssets: [HEISS],
    amounts: [],
    positions,
    ...weitere,
  });

  async function entwurf(positions: Position[], weitere: Partial<DocumentInput> = {}) {
    seq++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seq, 14]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `sammel-${seq}.jpg` });
    await documents.updateDocument(actor, id, eingabe(positions, weitere));
    return id;
  }

  const anlagen = (id: string) =>
    sql<{ name: string; account: string; cost: number; method: string; useful_life_months: number | null }[]>`
      select name, account, cost, method, useful_life_months from assets where document_id = ${id} order by name`;
  /** Sollbuchungen je Konto; nicht abziehbare Vorsteuer steht im Journal als eigene Zeile auf demselben Konto */
  const soll = (id: string) =>
    sql<{ account: string; debit: number }[]>`
      select l.account, sum(l.debit)::int as debit from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_id = ${id} and l.debit > 0 group by l.account order by l.account`;

  it.each([
    ["SKR03", "0490", "0480", "1576"],
    ["SKR04", "0690", "0670", "1406"],
  ] as const)("%s: eine Buchung, Vorsteuer einmal, je Gerät eine Anlage mit eigenen Angaben", async (kontenrahmen, ausstattung, gwg, vorsteuer) => {
    await reset(kontenrahmen);
    const id = await entwurf([position(900_000, 1), position(120_000, 1, { description: "Zubehör" }), position(1_400_000, 2), position(30_000, 3)], {
      furtherAssets: [HEISS, LESER],
    });
    await documents.bookDocument(actor, id);

    expect(await anlagen(id)).toEqual([
      { name: "Heißgetränkeautomat", account: ausstattung, cost: 1_400_000, method: "linear", useful_life_months: 96 },
      { name: "Kaltgetränkeautomat", account: ausstattung, cost: 1_020_000, method: "linear", useful_life_months: 60 },
      { name: "Kartenleser", account: gwg, cost: 30_000, method: "gwg", useful_life_months: null },
    ]);
    expect(await sql`select count(*)::int as n from journal_entries`).toEqual([{ n: 1 }]);
    expect(await soll(id)).toEqual(
      [
        { account: ausstattung, debit: 2_420_000 },
        { account: gwg, debit: 30_000 },
        { account: vorsteuer, debit: 465_500 },
      ].sort((a, b) => a.account.localeCompare(b.account)),
    );
    expect((await vat.computeVatFigures({ year: 2026, month: 11 })).kz66).toBe(465_500);
  });

  it("die Vorschau zeigt dieselben Zeilen, wie sie gebucht werden", async () => {
    await reset();
    const positions = [position(900_000, 1), position(30_000, 2)];
    const weitere = { furtherAssets: [LESER] };
    const id = await entwurf(positions, weitere);
    const geplant = await vorschau.buchungsvorschau(id, eingabe(positions, weitere));
    if ("problem" in geplant) throw new Error(geplant.problem);
    await documents.bookDocument(actor, id);
    const zeilen = geplant.buchungen[0]!.zeilen.filter((z) => z.debit > 0).map(({ account, debit }) => ({ account, debit }));
    expect(zeilen.sort((a, b) => a.account.localeCompare(b.account))).toEqual([...(await soll(id))]);
  });

  it("Kleinunternehmer: die Steuer gehört zu den Kosten jeder Anlage", async () => {
    await reset("SKR03", { kleinunternehmer: true });
    const id = await entwurf([position(100_000, 1), position(200_000, 2)]);
    await documents.bookDocument(actor, id);
    expect((await anlagen(id)).map((a) => a.cost)).toEqual([238_000, 119_000]);
    expect(await soll(id)).toEqual([{ account: "0490", debit: 357_000 }]);
  });

  it("teilweiser Vorsteuerabzug: die Kosten der Anlagen ergeben centgenau ihre Sollbuchung", async () => {
    await reset();
    // 19 % aus 3 × 333,33 € halb abziehbar: Der Rundungscent darf weder fehlen noch doppelt zählen
    const id = await entwurf([position(33_333, 1), position(33_333, 2), position(33_333, 3)], { furtherAssets: [HEISS, LESER], vorsteuerAnteil: 5_000 });
    await documents.bookDocument(actor, id);
    const je = await anlagen(id);
    const gebucht = await soll(id);
    const summe = (konto: string) => je.filter((a) => a.account === konto).reduce((s, a) => s + a.cost, 0);
    expect(gebucht.filter((z) => z.account !== "1576").map((z) => [z.account, z.debit])).toEqual([
      ["0480", summe("0480")],
      ["0490", summe("0490")],
    ]);
    expect(je.reduce((s, a) => s + a.cost, 0) + gebucht.find((z) => z.account === "1576")!.debit).toBe(99_999 + 19_000);
    // Von Hand, je Zeile gerundet und der Restcent an der ersten: Steuer 63,34 + 63,33 + 63,33, abziehbar 31,66 + 31,67 + 31,67
    expect(je.map((a) => [a.name, a.cost])).toEqual([
      ["Heißgetränkeautomat", 36_499],
      ["Kaltgetränkeautomat", 36_501],
      ["Kartenleser", 36_499],
    ]);
  });

  it("mehrere Positionen ohne Angabe bleiben eine Anlage, wie bisher", async () => {
    await reset();
    const id = await entwurf([position(100_000, null), position(20_000, null)], { furtherAssets: [] });
    await documents.bookDocument(actor, id);
    expect((await anlagen(id)).map((a) => [a.name, a.cost])).toEqual([["Kaltgetränkeautomat", 120_000]]);
  });

  it("jede Anlage bekommt die Kostenstelle ihrer Positionen", async () => {
    await reset();
    const [a] = await sql<{ id: string }[]>`insert into cost_centers(dimension,code,name,created_by) values('kost1','100','Halle','test') returning id`;
    const [b] = await sql<{ id: string }[]>`insert into cost_centers(dimension,code,name,created_by) values('kost1','200','Bahnhof','test') returning id`;
    const id = await entwurf([position(100_000, 1, { kost1Id: a!.id }), position(200_000, 2, { kost1Id: b!.id })]);
    await documents.bookDocument(actor, id);
    expect(await sql`select name, kost1_id from assets order by name`).toEqual([
      { name: "Heißgetränkeautomat", kost1_id: b!.id },
      { name: "Kaltgetränkeautomat", kost1_id: a!.id },
    ]);
    const verschieden = await entwurf([position(100_000, 1, { kost1Id: a!.id }), position(5_000, 1, { kost1Id: b!.id }), position(200_000, 2)]);
    await expect(documents.bookDocument(actor, verschieden)).rejects.toThrow(/„Kaltgetränkeautomat“: Alle Positionen brauchen dieselbe Kostenstelle/);
  });

  it("hält an, wenn eine Anlage keine Position hat oder eine Position auf keine Anlage zeigt", async () => {
    await reset();
    const ohnePosition = await entwurf([position(100_000, 1), position(200_000, 1)]);
    await expect(documents.bookDocument(actor, ohnePosition)).rejects.toThrow(/„Heißgetränkeautomat“ hat keine Position/);
    const ohneAnlage = await entwurf([position(100_000, 1), position(200_000, 2), position(5_000, 4)]);
    await expect(documents.bookDocument(actor, ohneAnlage)).rejects.toThrow(/Position 3 gehört zu keinem Anlagegut/);
    expect(await sql`select count(*)::int as n from assets`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from journal_entries`).toEqual([{ n: 0 }]);
  });

  it("prüft die GWG-Grenze je Anlage, nicht am ganzen Beleg", async () => {
    await reset();
    const id = await entwurf([position(70_000, 1), position(70_000, 2)], { asset: LESER, furtherAssets: [{ ...LESER, name: "Monitor" }] });
    await documents.bookDocument(actor, id);
    expect((await anlagen(id)).map((a) => a.cost)).toEqual([70_000, 70_000]);
    const zuTeuer = await entwurf([position(70_000, 1), position(90_000, 2)], { asset: LESER, furtherAssets: [{ ...LESER, name: "Monitor" }] });
    await expect(documents.bookDocument(actor, zuTeuer)).rejects.toThrow(/„Monitor“: .*800/);
  });

  it("GmbH: je Gerät eine Anlage, eine Buchung", async () => {
    await reset("SKR04", { rechtsform: "gmbh", art: "soll" });
    const id = await entwurf([position(100_000, 1), position(200_000, 2)]);
    await documents.bookDocument(actor, id);
    expect((await anlagen(id)).map((a) => a.cost)).toEqual([200_000, 100_000]);
    expect(await soll(id)).toEqual([
      { account: "0690", debit: 300_000 },
      { account: "1406", debit: 57_000 },
    ]);
  });

  it.each([
    ["innergemeinschaftlichem Erwerb", { reverseCharge: "ig_erwerb", supplierUstId: "ATU12345678" }, /Innergemeinschaftlicher Erwerb mit/],
    ["Fremdwährung", { currency: "USD", exchangeRate: "1.1000" }, /Fremdwährung mit/],
  ] as const)("bei %s nur ein Anlagegut", async (_fall, weitere, meldung) => {
    await reset();
    const id = await entwurf([position(100_000, 1), position(200_000, 2)], weitere as Partial<DocumentInput>);
    await expect(documents.bookDocument(actor, id)).rejects.toThrow(meldung);
    expect(await sql`select count(*)::int as n from assets`).toEqual([{ n: 0 }]);
  });

  describe("Abrechnung über einen Zeitraum (#3005): gebucht wird die Differenz, die Positionen sind nur die Aufstellung", () => {
    // 1.000 € netto Kosten zu 19 %, 833 € vorausbezahlt, Saldo 357 €: gebucht werden 300 € und 57 € Vorsteuer
    const abrechnung = { abrechnung: { aufwand: 119_000, zahlungen: [83_300], saldo: 35_700, kostensumme: 119_000, betrag: 35_700 } } as Partial<DocumentInput>;
    const NOTEBOOK: Asset = { name: "Notebook", kind: "edv", method: "digital", usefulLifeMonths: null };

    it("ein Anlagegut: Kosten und Konto im Verzeichnis wie in der Buchung", async () => {
      await reset();
      const id = await entwurf([position(60_000, null), position(40_000, null)], { ...abrechnung, asset: NOTEBOOK, furtherAssets: [] });
      await documents.bookDocument(actor, id);
      expect((await anlagen(id)).map((a) => [a.account, a.cost])).toEqual([["0420", 30_000]]);
      expect(await soll(id)).toEqual([
        { account: "0420", debit: 30_000 },
        { account: "1576", debit: 5_700 },
      ]);
    });

    it.each([
      ["Computer", NOTEBOOK, "0420"],
      ["GWG", LESER, "0480"],
      ["Sammelposten", { ...LESER, method: "sammelposten" }, "0485"],
    ] as const)("%s, vor #1469 immer auf 0490 gebucht: der Abgleich nimmt es als Bestand, ein anderes Konto nicht", async (_, asset, konto) => {
      await reset();
      const id = await entwurf([position(100_000, null)], { ...abrechnung, asset, furtherAssets: [] });
      await documents.bookDocument(actor, id);
      const befunde = async (gebucht: string) => {
        await sql.begin(async (tx) => {
          await tx`set local session_replication_role = replica`;
          await tx`update journal_lines l set account = ${gebucht} from journal_entries e
            where e.id = l.entry_id and e.source_id = ${id} and l.account in (${konto}, '0490', '0400')`;
        });
        return (await vorgang.vorgangZeilen(2026)).map((z) => z.posten.replace(/^.*: /, ""));
      };
      expect(await befunde(konto)).toEqual([]);
      expect(await befunde("0490")).toEqual([]);
      expect(await befunde("0400")).toEqual(["Konto 0400", `Konto ${konto}`]);
    });

    it("die GWG-Grenze gilt für die gebuchte Differenz", async () => {
      await reset();
      const id = await entwurf([position(100_000, null)], { ...abrechnung, asset: LESER, furtherAssets: [] });
      await documents.bookDocument(actor, id);
      expect((await anlagen(id)).map((a) => a.cost)).toEqual([30_000]);
    });

    it("mehrere Anlagegüter gehen nicht", async () => {
      await reset();
      const id = await entwurf([position(60_000, 1), position(40_000, 2)], abrechnung);
      await expect(documents.bookDocument(actor, id)).rejects.toThrow(/Abrechnung .*nur ein Anlagegut/);
      expect(await sql`select count(*)::int as n from assets`).toEqual([{ n: 0 }]);
    });
  });

  it("nennt die Anlagen in der Reihenfolge des Belegs, auch bei gleichen Namen und nach dem Umbenennen", async () => {
    await reset();
    const id = await entwurf([position(100_000, 1), position(200_000, 2), position(300_000, 3)], { furtherAssets: [HEISS, KALT] });
    await documents.bookDocument(actor, id);
    const namen = async () => (await assets.assetsOfDocument(id)).map((a) => a.name);
    expect(await namen()).toEqual(["Kaltgetränkeautomat", "Heißgetränkeautomat", "Kaltgetränkeautomat"]);
    const [erste] = await assets.assetsOfDocument(id);
    await sql`update assets set name = 'Zapfanlage' where id = ${erste!.id}`;
    expect(await namen()).toEqual(["Zapfanlage", "Heißgetränkeautomat", "Kaltgetränkeautomat"]);
    // Dieselbe Nummer am selben Beleg gibt es nicht zweimal, auch nicht neben einer Anlage von vor #1469 ohne Nummer
    const doppelt = (
      nummer: number | null,
    ) => sql`insert into assets(name, kind, account, method, acquisition_date, cost, useful_life_months, document_id, document_asset_number)
      values('Doppelt', 'sonstiges', '0490', 'linear', '2026-11-04', 100, 60, ${id}, ${nummer})`;
    await expect(doppelt(2)).rejects.toThrow(/assets_document_asset_number/);
    await expect(doppelt(null)).rejects.toThrow(/assets_document_asset_number/);
  });

  it("„Beim Kauf Vorsteuer gezogen“ gilt je Anlage: ohne ausgewiesene Steuer nicht vorbelegt (§ 3 Abs. 1b Satz 2 UStG)", async () => {
    await reset();
    const id = await entwurf([position(100_000, 1, { taxRate: 0 as Position["taxRate"] }), position(200_000, 2)]);
    await documents.bookDocument(actor, id);
    const je = await Promise.all((await assets.assetsOfDocument(id)).map(async (a) => (await assets.getAsset(a.id))!.documentInputVat));
    expect(je).toEqual([false, true]);
  });

  it("„Beim Kauf Vorsteuer gezogen“ auch für die Position ohne Nummer: Sie gehört zur ersten Anlage", async () => {
    await reset();
    const id = await entwurf([position(100_000, null), position(200_000, 2)]);
    await documents.bookDocument(actor, id);
    const je = await Promise.all((await assets.assetsOfDocument(id)).map(async (a) => (await assets.getAsset(a.id))!.documentInputVat));
    expect(je).toEqual([true, true]);
  });

  it("„Beim Kauf Vorsteuer gezogen“ bei zwei Betrieben: nur die Anlage des Betriebs mit Vorsteuerabzug", async () => {
    await reset();
    await sql`update company set taetigkeit = 'Photovoltaik', einkunftsart = 'gewerbe'`;
    await kostenstellen.setBetriebe(actor, true);
    const [pv] = await kostenstellen.listBetriebe();
    const lehre = await kostenstellen.createBetrieb(actor, { name: "Lehrtätigkeit", einkunftsart: "selbstaendig", ohneVorsteuerabzug: true });
    const kost = (code: string, betriebId: string) => kostenstellen.createCostCenter(actor, { dimension: "kost1", code, name: code, betriebId });
    const id = await entwurf([position(100_000, 1, { kost1Id: await kost("LEHRE", lehre) }), position(200_000, 2, { kost1Id: await kost("PV", pv!.id) })]);
    await documents.bookDocument(actor, id);
    expect((await anlagen(id)).map((a) => a.cost)).toEqual([200_000, 119_000]);
    const je = await Promise.all((await assets.assetsOfDocument(id)).map(async (a) => (await assets.getAsset(a.id))!.documentInputVat));
    expect(je).toEqual([false, true]);
  });

  it("neben anderen Kategorien gibt es weiter keine Anlage", async () => {
    await reset();
    const id = await entwurf([position(100_000, 1), position(5_000, null, { category: "software" })]);
    await expect(documents.bookDocument(actor, id)).rejects.toThrow(/Anlagegüter lassen sich nicht neben anderen Kategorien buchen/);
  });

  it.each([
    ["ist", "SKR03"],
    ["soll", "SKR04"],
  ] as const)("EÜR (%s, %s): nur AfA je Anlage und gezahlte Vorsteuer, über die Bank bezahlt", async (art, kontenrahmen) => {
    await reset(kontenrahmen, { art });
    const id = await entwurf([position(600_000, 1), position(960_000, 2), position(30_000, 3)], { furtherAssets: [HEISS, LESER] });
    await documents.bookDocument(actor, id);
    await bank.importStatement(actor, { bytes: dkbCsv("-18.921,00"), filename: `${crypto.randomUUID()}.csv` }, null);
    const [t] = await sql<{ id: string; amount: number }[]>`select id, amount from bank_transactions`;
    await bank.allocate(actor, { kind: "document", transactionId: t!.id, documentId: id, amount: t!.amount });
    await assets.bookDepreciation(actor, 2026, "2026-12-31");
    // Zwei Monate: 6.000 € auf 60 und 9.600 € auf 96 Monate je 200 €
    const ausgaben = (await reports.euerForYear(2026)).ausgaben.filter((l) => l.amount !== 0).map((l) => [l.key, l.amount]);
    expect(ausgaben).toEqual([
      ["afa", 40_000],
      ["gwg", 30_000],
      ["vorsteuer", 302_100],
    ]);
    expect(abgleich.abweichungen((await abgleich.euerAbgleich(2026)).zeilen)).toEqual([]);
  });

  it("Duplizieren nimmt alle Anlagen und ihre Positionen mit", async () => {
    await reset();
    const id = await entwurf([position(100_000, 1), position(200_000, 2)]);
    const { duplicateDocument } = await import("./duplizieren.ts");
    const { id: kopie } = await duplicateDocument(actor, id, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seq, 15]), filename: "kopie.jpg" });
    const geladen = (await documents.getDocument(kopie))!;
    expect([geladen.document.asset?.name, geladen.document.furtherAssets?.map((a) => a.name)]).toEqual(["Kaltgetränkeautomat", ["Heißgetränkeautomat"]]);
    expect(geladen.positionen.map((p) => p.assetNumber)).toEqual([1, 2]);
  });
});
