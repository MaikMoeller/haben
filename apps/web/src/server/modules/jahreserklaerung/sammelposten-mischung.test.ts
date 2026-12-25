import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Hinweis, wenn im Wirtschaftsjahr neben einem Sammelposten eine Anschaffung über 250 € bis 1.000 € netto anders
 * abgeschrieben wird (#3923, § 6 Abs. 2a Satz 5 EStG). Alle Daten sind erfunden.
 */
describe.skipIf(!testDatabaseUrl)("Sammelposten und GWG im selben Wirtschaftsjahr (Postgres, #3923)", { timeout: 60_000 }, () => {
  let sql: postgres.Sql;
  let assets: typeof import("../buchhaltung/assets.ts");
  let iab: typeof import("../buchhaltung/iab.ts");
  let documents: typeof import("../belege/documents.ts");
  let cancellation: typeof import("../belege/cancellation.ts");
  let annual: typeof import("./annual.ts");
  let kapg: typeof import("./kapg-erklaerung.ts");
  let mischung: typeof import("./sammelposten-mischung.ts");
  const actor = "test-user";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    assets = await import("../buchhaltung/assets.ts");
    iab = await import("../buchhaltung/iab.ts");
    documents = await import("../belege/documents.ts");
    cancellation = await import("../belege/cancellation.ts");
    annual = await import("./annual.ts");
    kapg = await import("./kapg-erklaerung.ts");
    mischung = await import("./sammelposten-mischung.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  type Firma = {
    kontenrahmen?: "SKR03" | "SKR04";
    versteuerung?: "ist" | "soll";
    kleinunternehmer?: boolean;
    gmbh?: boolean;
    beginn?: number;
    betriebe?: boolean;
  };
  async function reset({ kontenrahmen = "SKR03", versteuerung = "ist", kleinunternehmer = false, gmbh = false, beginn = 1, betriebe = false }: Firma = {}) {
    await leeren(
      sql,
    )`truncate audit_log, audit_chain, kleinunternehmer_changes, accounting_transitions, annual_submissions, year_closings, journal_lines, journal_entries, document_amounts, document_splits, documents,
      cost_centers, betriebe, asset_depreciations, assets, iab_zuordnungen, iab_abzuege, company cascade`;
    await sql`insert into company (id, name, rechtsform, mehrere_betriebe, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung,
                                   einkunftsart, taetigkeit, kleinunternehmer, wirtschaftsjahr_beginn)
      values (1, 'Testfirma', ${gmbh ? "gmbh" : "einzelunternehmen"}, ${betriebe}, 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com',
              '198/113/10010', 'BY', ${kontenrahmen}, ${versteuerung}, ${gmbh ? null : "selbstaendig"}, 'Beratung', ${kleinunternehmer}, ${beginn})`;
  }

  type Eingabe = Partial<Parameters<typeof assets.createAsset>[1]>;
  const anlage = (name: string, method: string, cost: number, acquisitionDate = "2025-04-10", mehr: Eingabe = {}) =>
    assets.createAsset(actor, {
      name,
      kind: "sonstiges",
      method,
      acquisitionDate,
      cost,
      usefulLifeMonths: method === "linear" ? 60 : null,
      openingDate: null,
      openingBookValue: null,
      disposalDate: null,
      note: "",
      ...mehr,
    } as never);

  type Position = { net: number; category?: string; parentId?: number; kost1Id?: string };
  async function beleg(positionen: Position[], asset: object | null = null, datum = "2025-05-12") {
    lauf++;
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, lauf, 39, 23]), filename: `h-${lauf}.jpg` });
    const net = positionen.reduce((s, p) => s + p.net, 0);
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Technikhaus",
        supplierUstId: "",
        invoiceNumber: `T-${lauf}`,
        documentDate: datum,
        dueDate: null,
        payment: "privat",
        note: "",
        amounts: [{ taxRate: 1900, net, tax: Math.round(net * 0.19) }],
        positions: positionen.map((p) => ({ category: asset ? "anlage" : "hardware", taxRate: 1900, ...p })),
        asset,
      } as never),
    );
    await documents.bookDocument(actor, id);
    return { id, name: `Beleg Technikhaus T-${lauf}` };
  }

  /** Stellt gebuchte Daten auf einen Stand um, den die Oberfläche nicht mehr erzeugt: ohne Trigger und Fremdschlüssel, nur in dieser Transaktion */
  const umstellen = (aenderung: (tx: postgres.TransactionSql) => PromiseLike<unknown>) =>
    sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await aenderung(tx);
    });

  const gemischt = async (year = 2025) => (await mischung.sammelpostenMischungImJahr(year)).map((m) => [m.sammelposten, m.anders]);
  const hinweise = (issues: readonly { tone: string; text: string }[]) => issues.filter((i) => i.text.includes("Sammelposten"));

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("GWG und Sammelposten zu je 600 € aus Belegen: Hinweis in der Anlage EÜR, nichts gesperrt (%s, %s)", async (kontenrahmen, versteuerung) => {
    await reset({ kontenrahmen, versteuerung });
    await beleg([{ net: 60_000 }], { name: "Monitor", kind: "sonstiges", method: "gwg", usefulLifeMonths: null });
    await beleg([{ net: 60_000 }], { name: "Schreibtisch", kind: "buero", method: "sammelposten", usefulLifeMonths: null });
    await assets.bookDepreciation(actor, 2025, "2026-01-10");
    const { euer, est } = await annual.annualOverview(2025, "2026-02-10");
    const [hinweis, ...weitere] = hinweise(euer.issues);
    expect(weitere).toEqual([]);
    // Der Link führt zu den Anlagen des erklärten Jahres, nicht des laufenden
    expect(hinweis).toMatchObject({ tone: "hinweis", link: "/anlagen", jahr: 2025 });
    expect(hinweis!.text).toContain("Im Sammelposten (über fünf Jahre verteilt): „Schreibtisch“. Anders abgesetzt: „Monitor“.");
    // Bei der EÜR steht er dort und nicht noch einmal bei der Einkommensteuer
    expect(hinweise(est!.issues)).toEqual([]);
  });

  it("nur GWG, nur Sammelposten oder daneben nur bis 250 € bzw. über 1.000 € netto: kein Hinweis", async () => {
    await reset();
    await anlage("Monitor", "gwg", 60_000);
    expect(await gemischt()).toEqual([]);
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000);
    await anlage("Lampe", "gwg", 25_000);
    await anlage("Schrank", "linear", 100_001);
    expect(await gemischt()).toEqual([]);
    await anlage("Stuhl", "gwg", 25_001);
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Stuhl"]]]);
  });

  it("lineare Abschreibung und Computer mit einem Jahr Nutzungsdauer zählen mit (BMF vom 30.09.2010, Rn. 9 und 11)", async () => {
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000);
    await anlage("Regal", "linear", 100_000);
    await anlage("Notebook", "digital", 90_000, "2025-04-11", { kind: "edv" });
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Regal", "Notebook"]]]);
  });

  it("verschiedene Wirtschaftsjahre: kein Hinweis; bei Beginn im Oktober zählt das Wirtschaftsjahr, nicht das Kalenderjahr", async () => {
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000, "2024-12-30");
    await anlage("Monitor", "gwg", 60_000, "2025-01-02");
    expect([await gemischt(2024), await gemischt(2025)]).toEqual([[], []]);
    // 01.10.2024 bis 30.09.2025 ist das Wirtschaftsjahr 2025
    await reset({ gmbh: true, beginn: 10 });
    await anlage("Schreibtisch", "sammelposten", 60_000, "2024-12-30");
    await anlage("Monitor", "gwg", 60_000, "2025-01-02");
    await anlage("Drucker", "gwg", 60_000, "2025-10-01");
    expect([await gemischt(2024), await gemischt(2025), await gemischt(2026)]).toEqual([[], [[["Schreibtisch"], ["Monitor"]]], []]);
    // GmbH und UG haben keine Anlage EÜR: Der Hinweis steht bei der Körperschaftsteuer
    const stand = await kapg.kapgErklaerungen(2025, "2026-02-10");
    expect(hinweise(stand!.kst.issues)).toMatchObject([{ tone: "hinweis", link: "/anlagen", jahr: 2025 }]);
    expect(hinweise(stand!.gewst.issues)).toEqual([]);
  });

  it("übernommene Anlagen zählen nur, wenn sie im Jahr der Anschaffung nach Haben kamen", async () => {
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000, "2024-03-01", { openingDate: "2025-01-01", openingBookValue: 48_000 });
    await anlage("Monitor", "linear", 60_000, "2024-04-01", { openingDate: "2025-01-01", openingBookValue: 51_000 });
    await anlage("Stuhl", "gwg", 60_000);
    expect([await gemischt(2024), await gemischt(2025)]).toEqual([[], []]);
    await anlage("Regal", "sammelposten", 60_000, "2025-02-01", { openingDate: "2025-06-01", openingBookValue: 50_000 });
    expect(await gemischt(2025)).toEqual([[["Regal"], ["Stuhl"]]]);
  });

  it("was im Jahr der Anschaffung schon abging, gehört nicht in den Sammelposten (BMF, Rn. 10); ein späterer Abgang ändert nichts", async () => {
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000);
    await anlage("Monitor", "gwg", 60_000, "2025-04-10", { disposalDate: "2025-12-31" });
    expect(await gemischt()).toEqual([]);
    await anlage("Stuhl", "gwg", 60_000, "2025-04-10", { disposalDate: "2026-01-01" });
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Stuhl"]]]);
    // Auch der Sammelposten selbst zählt nicht, wenn sein einziges Gut im Jahr der Anschaffung abging
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000, "2025-04-10", { disposalDate: "2025-10-01" });
    await anlage("Monitor", "gwg", 60_000);
    expect(await gemischt()).toEqual([]);
  });

  it("ohne Vorsteuerabzug zählt das Netto des Belegs, nicht die Anschaffungskosten mit Umsatzsteuer", async () => {
    await reset({ kleinunternehmer: true });
    await beleg([{ net: 60_000 }], { name: "Schreibtisch", kind: "buero", method: "sammelposten", usefulLifeMonths: null });
    // 285,60 € brutto
    await beleg([{ net: 24_000 }], { name: "Lampe", kind: "sonstiges", method: "gwg", usefulLifeMonths: null });
    expect(await gemischt()).toEqual([]);
    // 1.130,50 € brutto
    await beleg([{ net: 95_000 }], { name: "Regal", kind: "buero", method: "linear", usefulLifeMonths: 60 });
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Regal"]]]);
  });

  it("ohne Vorsteuerabzug und ohne Beleg zählen die Anschaffungskosten ohne 19 % Umsatzsteuer", async () => {
    await reset({ kleinunternehmer: true });
    await anlage("Schreibtisch", "sammelposten", 71_400);
    // 240 € netto
    await anlage("Lampe", "gwg", 28_560);
    expect(await gemischt()).toEqual([]);
    // 950 € netto
    await anlage("Regal", "linear", 113_050);
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Regal"]]]);
  });

  it("was im Sammelposten steht, zählt mit jedem Netto: Die Wahl ist dort schon getroffen", async () => {
    await reset({ kleinunternehmer: true });
    // Angelegt mit 280 € in den Grenzen, ohne 19 % Umsatzsteuer darunter (235,29 €)
    await anlage("Stehlampe", "sammelposten", 28_000);
    await anlage("Monitor", "gwg", 71_400);
    expect(await gemischt()).toEqual([[["Stehlampe"], ["Monitor"]]]);
  });

  it("nach einem Investitionsabzugsbetrag zählen die geminderten Kosten (§ 7g Abs. 2 Satz 3 EStG)", async () => {
    await reset();
    await anlage("Schreibtisch", "sammelposten", 60_000);
    const maschine = await anlage("Fräse", "linear", 150_000);
    expect(await gemischt()).toEqual([]);
    const abzug = await iab.iabErfassen(actor, { jahr: 2024, betrag: 75_000, art: "altbestand" });
    await iab.iabZuordnen(actor, maschine.id, { iabId: abzug.id, hinzurechnung: 75_000, herabsetzung: 75_000, nutzungBestaetigt: true });
    expect(await gemischt()).toEqual([[["Schreibtisch"], ["Fräse"]]]);
  });

  describe("Kategorie „Hardware“ ohne Eintrag im Anlagenverzeichnis", () => {
    it("Positionen über 250 € zählen mit, der Privatanteil gehört dazu; bis 250 € und storniert nicht", async () => {
      await reset();
      const erster = await beleg([{ net: 60_000 }]);
      expect(await gemischt()).toEqual([]);
      await anlage("Schreibtisch", "sammelposten", 60_000);
      await beleg([{ net: 25_000 }, { net: 20_000 }]);
      const anteilig = await beleg([{ net: 20_000 }, { net: 6_000, category: "privatentnahme", parentId: 1 }]);
      expect(await gemischt()).toEqual([[["Schreibtisch"], [erster.name, anteilig.name]]]);
      await cancellation.cancelDocument(actor, erster.id, {}, "2025-06-01");
      await cancellation.cancelDocument(actor, anteilig.id, {}, "2025-06-01");
      expect(await gemischt()).toEqual([]);
    });

    it("im vorigen Wirtschaftsjahr gebucht: kein Hinweis", async () => {
      await reset();
      await anlage("Schreibtisch", "sammelposten", 60_000);
      await beleg([{ net: 60_000 }], null, "2024-12-31");
      expect(await gemischt()).toEqual([]);
    });

    it("als offen übernommener Altbeleg zählt am Belegdatum, nicht am Tag der Übernahme", async () => {
      await reset();
      await anlage("Schreibtisch", "sammelposten", 60_000, "2024-04-10");
      await anlage("Regal", "sammelposten", 60_000);
      const alt = await beleg([{ net: 60_000 }], null, "2025-01-01");
      const [lauf] = await sql`insert into lexoffice_imports (source, status, progress) values ('lexoffice', 'fertig', '{}') returning id`;
      const [altbeleg] =
        await sql`insert into lexoffice_vouchers (lexoffice_id, import_id, type, direction, date, status, net, tax, gross, taxes, categories, raw)
        values (${alt.id}, ${lauf!.id}, 'purchaseinvoice', 'ausgabe', '2024-12-15', 'open', 60000, 11400, 71400, '[]', '[]', '{}') returning id`;
      const nurAltesJahr = [[[["Schreibtisch"], [alt.name]]], []];
      // Wie nach legacy-open-uebernahme.ts: gebucht am 01.01., das Belegdatum liegt davor
      await umstellen((tx) => tx`update documents set document_date = '2024-12-15', lexoffice_voucher_id = ${altbeleg!.id} where id = ${alt.id}`);
      expect([await gemischt(2024), await gemischt(2025)]).toEqual(nurAltesJahr);
      // Steckt der Posten schon in der Eröffnung, gibt es keine eigene Buchung
      await umstellen(async (tx) => {
        await tx`delete from journal_lines where entry_id in (select id from journal_entries where source_type = 'document' and source_id = ${alt.id})`;
        await tx`delete from journal_entries where source_type = 'document' and source_id = ${alt.id}`;
      });
      expect([await gemischt(2024), await gemischt(2025)]).toEqual(nurAltesJahr);
    });

    it("sonst zählt der Tag der Buchung, auch wenn das Belegdatum im nächsten Jahr liegt", async () => {
      await reset();
      await anlage("Schreibtisch", "sammelposten", 60_000, "2024-04-10");
      await anlage("Regal", "sammelposten", 60_000);
      const { id, name } = await beleg([{ net: 60_000 }], null, "2024-12-20");
      await umstellen((tx) => tx`update documents set document_date = '2025-01-10' where id = ${id}`);
      expect([await gemischt(2024), await gemischt(2025)]).toEqual([[[["Schreibtisch"], [name]]], []]);
    });

    it("Altbestand ohne gespeicherte Positionen: Die Kategorie am Beleg zählt", async () => {
      await reset();
      await anlage("Schreibtisch", "sammelposten", 60_000);
      const { id, name } = await beleg([{ net: 60_000 }]);
      await umstellen(async (tx) => {
        await tx`delete from document_splits where document_id = ${id}`;
        await tx`update documents set category = 'hardware' where id = ${id}`;
      });
      expect(await gemischt()).toEqual([[["Schreibtisch"], [name]]]);
    });
  });

  it("mehrere Betriebe: verglichen wird je Betrieb, der Hinweis steht beim betroffenen und bei Gesamt", async () => {
    await reset({ betriebe: true });
    const betrieb = async (name: string, rueckfall: boolean) => {
      const [b] =
        await sql`insert into betriebe (name, einkunftsart, is_fallback, created_by) values (${name}, 'selbstaendig', ${rueckfall}, 'test') returning id`;
      const [k] =
        await sql`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values ('kost1', ${name}, ${name}, ${b!.id}, 'test') returning id`;
      return { id: b!.id as string, kost1Id: k!.id as string };
    };
    const beratung = await betrieb("Beratung", true);
    const lehre = await betrieb("Lehre", false);
    // Ohne KOST1: Betrieb für Buchungen ohne KOST1, also Beratung
    await anlage("Schreibtisch", "sammelposten", 60_000);
    await anlage("Monitor", "gwg", 60_000, "2025-04-10", { kost1Id: lehre.kost1Id });
    await beleg([{ net: 60_000, kost1Id: lehre.kost1Id }]);
    expect(await gemischt()).toEqual([]);
    await anlage("Stuhl", "gwg", 60_000, "2025-04-10", { kost1Id: beratung.kost1Id });
    const { euer } = await annual.annualOverview(2025, "2026-02-10");
    const je = new Map(euer.betriebe!.map((b) => [b.betrieb.id, hinweise(b.issues)]));
    expect(je.get(lehre.id)).toEqual([]);
    expect(je.get(beratung.id)).toMatchObject([{ tone: "hinweis", jahr: 2025 }]);
    expect(je.get(beratung.id)![0]!.text).toMatch(/^Betrieb „Beratung“: .*: „Schreibtisch“\. Anders abgesetzt: „Stuhl“\./);
    expect(hinweise(euer.issues)).toEqual(je.get(beratung.id));
  });

  it("bilanzierendes Einzelunternehmen ohne Anlage EÜR: Der Hinweis steht bei der Einkommensteuer", async () => {
    await reset();
    await sql`insert into year_closings (year) values (2024)`;
    const wechsel = await import("../gewinnermittlung/index.ts");
    const { stand } = await wechsel.bilanzEntwurf({ year: 2025, kind: "wechsel" }, "2026-02-10");
    const balances = [{ account: "1200", saldo: 100_000 }];
    await wechsel.bilanzFestschreiben(actor, { year: 2025, kind: "wechsel", stand, balances, corrections: [], bestaetigt: true }, "2026-02-10");
    await anlage("Schreibtisch", "sammelposten", 60_000);
    await anlage("Monitor", "gwg", 60_000);
    const { est } = await annual.annualOverview(2025, "2026-02-10");
    expect(est!.gewinnermittlung).toBe("bilanz");
    expect(hinweise(est!.issues)).toMatchObject([{ tone: "hinweis", link: "/anlagen" }]);
  });
});
