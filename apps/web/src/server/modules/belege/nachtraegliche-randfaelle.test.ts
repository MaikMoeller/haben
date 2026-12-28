import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { DocumentInput } from "./beleg-schema.ts";

/*
 * Nachträgliche Anschaffungskosten (#3938), Randfälle: Sperren, Ablehnungen, Kleinunternehmer, Abrechnung, ig. Erwerb und
 * Auswertungen. Der übliche Weg steht in nachtraegliche-anschaffungskosten.test.ts.
 */

type Angaben = NonNullable<DocumentInput["asset"]>;
type Position = NonNullable<DocumentInput["positions"]>[number];

const AUTOMAT: Angaben = { name: "Kaffeeautomat", kind: "sonstiges", method: "linear", usefulLifeMonths: 60 };
const GWG: Angaben = { name: "Kartenleser", kind: "sonstiges", method: "gwg", usefulLifeMonths: null };
const SAMMEL: Angaben = { ...GWG, method: "sammelposten" };
const SPAETER = "2032-01-01";

describe.skipIf(!testDatabaseUrl)("Nachträgliche Anschaffungskosten: Randfälle (Postgres, #3938)", () => {
  let sql: postgres.Sql;
  let documents: typeof import("./documents.ts");
  let buchhaltung: typeof import("../buchhaltung/index.ts");
  let ebilanz: typeof import("../jahreserklaerung/ebilanz.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "nachtrag";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    buchhaltung = await import("../buchhaltung/index.ts");
    ebilanz = await import("../jahreserklaerung/ebilanz.ts");
    stammdaten = await import("../stammdaten/index.ts");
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

  const usd = (datum: string, betrag: number, asset: Angaben) =>
    eingabe(datum, [position(betrag)], asset, {
      currency: "USD",
      exchangeRate: null,
      amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: betrag, originalTax: Math.round(betrag * 0.19) }],
    } as Partial<DocumentInput>);

  /** AfA buchen: erst die Anlage sperren, dann ins Audit-Log schreiben (bookDepreciationInTx) */
  async function gegenAfa(assetId: string, aktion: () => Promise<unknown>) {
    const andere = (await import("postgres")).default(testDatabaseUrl!, { max: 1, onnotice: () => {} });
    let laeuft: Promise<unknown> | undefined;
    const afa = await andere
      .begin(async (tx) => {
        await tx`select set_config('haben.actor', 'test:afa', true)`;
        const [b] = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await tx`select id from assets where id = ${assetId} for update`;
        laeuft = aktion().then(
          () => "ok",
          (e: unknown) => (e as Error).cause ?? e,
        );
        for (let i = 0; ; i++) {
          const [w] = await sql`select pid from pg_stat_activity where ${b!.pid} = any(pg_blocking_pids(pid))`;
          if (w) break;
          if (i > 500) throw new Error("keine Sperre");
          await new Promise((r) => setTimeout(r, 20));
        }
        await tx`update assets set note = 'AfA' where id = ${assetId}`;
      })
      .then(
        () => "ok",
        (e: unknown) => (e as Error).cause ?? e,
      );
    const ergebnis = await laeuft;
    await andere.end();
    return { afa: String(afa), ergebnis: String(ergebnis) };
  }
  it("Beleg und AfA buchen gleichzeitig: kein Deadlock", async () => {
    await reset();
    const { id: assetId } = await anlage();
    const id = await entwurf(eingabe("2026-03-02", [position(60_000)], zu(assetId)));
    expect(await gegenAfa(assetId, () => documents.bookDocument(actor, id))).toEqual({ afa: "ok", ergebnis: "ok" });
  });
  it("Duplikat eines Entwurfs zu einer gelöschten Anlage: wird ein neues Anlagegut", async () => {
    await reset();
    const angaben = { name: "Tisch", kind: "buero", method: "linear", acquisitionDate: "2024-01-15", cost: 130_000, usefulLifeMonths: 156 };
    const { id: assetId } = await buchhaltung.createAsset(
      actor,
      buchhaltung.assetInputSchema.parse({ ...angaben, openingDate: "2026-01-01", openingBookValue: 110_000, disposalDate: null, note: "" }),
    );
    const id = await entwurf(eingabe("2026-03-02", [position(1_000)], zu(assetId)));
    await buchhaltung.deleteAsset(actor, assetId);
    const { duplicateDocument } = await import("./duplizieren.ts");
    const kopie = await duplicateDocument(actor, id, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 77, 78, 79]), filename: "kopie.jpg" });
    expect((await documents.getDocument(kopie.id))!.document.asset).toEqual({ name: "Tisch", kind: "buero", method: "linear", usefulLifeMonths: 156 });
  });

  it("BWA: spätere Kosten eines GWG stehen im Monat ihres Belegs; der Stand der Auswertungen ändert sich mit ihnen", async () => {
    await reset();
    const { anlagenPosten } = await import("@haben/core");
    const { anlagenFuerBwa } = await import("../buchhaltung/assets-bwa.ts");
    const { buchungsstand } = await import("../gewinnermittlung/stand.ts");
    const { db } = await import("../../db/index.ts");
    const { id, documentId } = await anlage(40_000, GWG);
    await gebucht("2026-04-10", 60_000, zu(id));
    expect(anlagenPosten((await anlagenFuerBwa([2026]))[0]!).map((p) => [p.datum, p.zeilen])).toEqual([["2026-04-30", { gwg: 60_000 }]]);
    const vorher = await buchungsstand(db);
    await sql`insert into asset_additions(asset_id, document_id, document_asset_number, date, amount) values(${id}, ${documentId}, 9, '2026-05-01', 1)`;
    expect(await buchungsstand(db)).not.toBe(vorher);
  });

  it("Auswahl am Beleg nennt die Kosten samt nachträglichen, je Anlage", async () => {
    await reset();
    const { id } = await anlage();
    const andere = await anlage(120_000, { ...AUTOMAT, name: "Mühle" });
    await gebucht("2026-04-10", 60_000, zu(id));
    const entwurfId = await entwurf(eingabe("2026-05-02", [position(1_000)], AUTOMAT));
    const { vorhandeneAnlagen } = await buchhaltung.documentPageAssets(entwurfId, false);
    expect(new Map(vorhandeneAnlagen.map((a) => [a.id, a.cost]))).toEqual(
      new Map([
        [id, 360_000],
        [andere.id, 120_000],
      ]),
    );
  });

  it("andere KOST2 als die Anlage wird abgelehnt", async () => {
    await reset();
    const [k] = await sql<{ id: string }[]>`insert into cost_centers(dimension,code,name,created_by) values('kost2','200','Projekt','test') returning id`;
    const { id } = await anlage();
    const beleg = await entwurf(eingabe("2026-03-02", [position(60_000, null, { kost2Id: k!.id })], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/dieselbe Kostenstelle wie die Anlage/);
  });

  it("Kleinunternehmer, GWG: die Grenze zählt netto, auch in der Summe", async () => {
    await reset("SKR03", { kleinunternehmer: true });
    const { id } = await anlage(70_000, GWG);
    const zuViel = await entwurf(eingabe("2025-12-01", [position(10_001)], zu(id)));
    await expect(documents.bookDocument(actor, zuViel)).rejects.toThrow(/800 €/);
    await gebucht("2025-12-01", 6_000, zu(id));
    await gebucht("2025-12-02", 4_000, zu(id));
    expect(await sql`select amount::int as amount from asset_additions order by date`).toEqual([{ amount: 7_140 }, { amount: 4_760 }]);
    await expect(documents.bookDocument(actor, await entwurf(eingabe("2025-12-03", [position(1)], zu(id))))).rejects.toThrow(/800 €/);
  });

  it("Abrechnung über einen Zeitraum: nur die Differenz ist nachträglich, die GWG-Grenze zählt sie", async () => {
    await reset();
    const { id } = await anlage(20_000, GWG);
    const abrechnung = { aufwand: 119_000, zahlungen: [83_300], saldo: 35_700, kostensumme: 119_000, betrag: 35_700 };
    await gebucht("2025-12-01", 100_000, zu(id), { abrechnung } as Partial<DocumentInput>);
    expect(await sql`select amount::int as amount from asset_additions`).toEqual([{ amount: 30_000 }]);
    expect(await saldo("0480", "2025-12-31")).toBe(50_000);
    await expect(documents.bookDocument(actor, await entwurf(eingabe("2025-12-03", [position(30_001)], zu(id))))).rejects.toThrow(/800 €/);
    await gebucht("2025-12-04", 30_000, zu(id));
  });

  it("ig. Erwerb mit später Rechnung: Kosten am Tag der Entstehung, Fremdwährung umgerechnet", async () => {
    await reset();
    const { id } = await anlage();
    const beleg = await gebucht("2027-01-10", 60_000, zu(id), {
      supplierUstId: "ATU12345675",
      reverseCharge: "ig_erwerb",
      serviceFrom: "2026-11-20",
    } as Partial<DocumentInput>);
    const [e] = await sql`select date::text as date from journal_entries where source_id = ${beleg}`;
    expect(e!.date).toBe("2026-12-31");
    expect(await sql`select date::text as date, amount::int as amount from asset_additions`).toEqual([{ date: "2026-12-31", amount: 60_000 }]);
    const fremd = usd("2026-05-05", 100_000, zu(id));
    await gebucht("2026-05-05", 100_000, zu(id), { ...fremd, exchangeRate: "1.25", exchangeRateDate: "2026-05-05" } as Partial<DocumentInput>);
    expect(await sql`select amount::int as amount from asset_additions order by date`).toEqual([{ amount: 80_000 }, { amount: 60_000 }]);
  });

  it("GmbH mit Sonder-AfA im Steuerplan: Kosten im Anschaffungsjahr zählen in beiden Plänen", async () => {
    const { ebilanzPruefen } = await import("@haben/elster");
    await reset("SKR04", { art: "soll", rechtsform: "gmbh" });
    await sql`update company set journal_ab = 2025`;
    const { id } = await anlage();
    await gebucht("2025-11-03", 60_000, zu(id));
    await buchhaltung.updateAsset(actor, id, { name: "x", specialDepreciation: [{ year: 2025, amount: 50_000 }] });
    // 3.600 € auf 60 Monate, sechs in 2025
    expect((await zeileIm(id, 2025)).year).toMatchObject({ addition: 360_000, depreciation: 36_000, closing: 324_000 });
    await buchhaltung.bookDepreciation(actor, 2025, SPAETER);
    const { daten } = await ebilanz.ebilanzDaten(2025, await stammdaten.loadCompany());
    expect(daten.anlagen).toMatchObject([{ akAnfang: 0, zugaenge: 360_000 }]);
    expect(() => ebilanzPruefen({ year: 2025, ...daten })).not.toThrow();
  });

  it("früherer Kontenrahmen: Anlage nimmt keine Kosten mehr an", async () => {
    await reset();
    const { id } = await anlage();
    await sql`update company set kontenrahmen = 'SKR04'`;
    const beleg = await entwurf(eingabe("2026-03-02", [position(60_000)], zu(id)));
    await expect(documents.bookDocument(actor, beleg)).rejects.toThrow(/früheren Kontenrahmens/);
  });

  it("Umschlag über IAB: Sammelposten-Liste nennt eine Anlage nur mit Netto samt Kosten des Jahres im Rahmen", async () => {
    await reset();
    const { sammelpostenAnschaffungen } = await import("../buchhaltung/sammelposten-anschaffungen.ts");
    await anlage(50_000, SAMMEL);
    const { id } = await anlage(90_000, { ...AUTOMAT, name: "Drucker" });
    const namen = async () => (await sammelpostenAnschaffungen(2025)).map((a) => (a as { name: string }).name ?? String(a));
    const vorher = await namen();
    await gebucht("2025-12-01", 20_000, zu(id));
    expect({ vorher, nachher: await namen() }).toEqual({ vorher: expect.arrayContaining(["Drucker"]), nachher: ["Kartenleser"] });
  });
});
