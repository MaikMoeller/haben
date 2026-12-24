import { strFromU8, unzipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Vertipptes Jahr an einer Anlage oder einem geleasten Fahrzeug (#3804). Seit #3804 lehnt die Eingabe es ab; ein vorher
 * gespeicherter Eintrag darf Übersicht, Verzeichnis und Archiv nicht aufhalten und lässt sich berichtigen und löschen.
 */
const actor = "test-user";
const HEUTE = "2026-12-23";

describe.skipIf(!testDatabaseUrl)("Anlage mit Jahr 9999 (Postgres)", () => {
  let sql: postgres.Sql;
  let buchhaltung: typeof import("./index.ts");
  let documents: typeof import("../belege/documents.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    buchhaltung = await import("./index.ts");
    documents = await import("../belege/documents.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate asset_depreciations, assets, leased_vehicles, journal_lines, journal_entries, document_amounts, documents, company cascade`;
    await sql`insert into company (id, name, versteuerung, kontenrahmen, bundesland) values (1, 'Testfirma', 'ist', 'SKR03', 'BY')`;
  });

  const laptop = {
    name: "Laptop",
    kind: "edv" as const,
    method: "linear" as const,
    acquisitionDate: "2026-01-01",
    cost: 90_000,
    usefulLifeMonths: 36,
    openingDate: "2026-01-01",
    openingBookValue: 90_000,
    disposalDate: null,
    note: "",
  };
  const vertippt = { ...laptop, name: "Vertippt", acquisitionDate: "9999-09-01", openingDate: "9999-09-01" };

  /** Beleg über 1.000 € netto, privat bezahlt */
  async function erfassen(documentDate: string, category: "anlage" | "buero") {
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7]), filename: "beleg.jpg" });
    await documents.updateDocument(
      actor,
      id,
      mitKontierung({
        supplierName: "Testhandel",
        supplierUstId: "",
        invoiceNumber: "A-1",
        documentDate,
        serviceFrom: null,
        dueDate: null,
        category,
        payment: "privat",
        note: "",
        amounts: [{ taxRate: 1900, net: 100_000, tax: 19_000 }],
        asset: category === "anlage" ? { name: "Server", kind: "edv", method: "linear", usefulLifeMonths: 36 } : null,
      }),
    );
    return id;
  }

  async function buchen(documentDate: string, category: "anlage" | "buero") {
    const id = await erfassen(documentDate, category);
    await documents.bookDocument(actor, id);
    return id;
  }

  it.each([
    ["Einzelunternehmen", {}],
    ["GmbH mit Wirtschaftsjahr ab Juli", { rechtsform: "gmbh", wirtschaftsjahr_beginn: 7 }],
  ])(
    "Verzeichnis, offene AfA und Archiv gehen weiter: %s",
    async (_, firma) => {
      if (Object.keys(firma).length > 0) await sql`update company set ${sql(firma)}`;
      await buchhaltung.createAsset(actor, laptop);
      const { id } = await buchhaltung.createAsset(actor, vertippt);

      const liste = await buchhaltung.listAssets(2026);
      expect(liste.map((a) => [a.name, a.closing !== null, a.pending])).toEqual([
        ["Laptop", true, true],
        ["Vertippt", false, false],
      ]);
      expect((await buchhaltung.getAsset(id))?.asset.acquisitionDate).toBe("9999-09-01");
      expect((await buchhaltung.pendingDepreciation(HEUTE)).map(({ year, count }) => [year, count])).toContainEqual([2026, 1]);
      expect(await buchhaltung.afaBuchenStand(2026, HEUTE)).toMatchObject({ anlagen: 1, buchbar: true });

      const { exportYear } = await import("../archiv/export.ts");
      const { jahreMitDaten } = await import("../archiv/vollexport-jahre.ts");
      const teile: Uint8Array[] = [];
      for await (const teil of exportYear(2026)) teile.push(teil);
      const zip = unzipSync(Buffer.concat(teile));
      expect(Object.entries(zip).some(([name, inhalt]) => name.endsWith(".csv") && strFromU8(inhalt).includes("Laptop"))).toBe(true);
      expect(await jahreMitDaten(new Date(`${HEUTE}T12:00:00Z`))).toContain(2026);
    },
    60_000,
  );

  it("Anlage EÜR und AfA-Buchung des laufenden Jahres lassen sie aus", async () => {
    await buchhaltung.createAsset(actor, laptop);
    await buchhaltung.createAsset(actor, vertippt);
    const { euerYear } = await import("../jahreserklaerung/index.ts");
    expect((await euerYear(2026)).pendingAssets).toBe(1);
    expect(await buchhaltung.bookDepreciation(actor, 2026, HEUTE)).toEqual({ booked: 1, vehicles: 0 });
  }, 60_000);

  it("lässt sich berichtigen und löschen, aber nicht wieder vertippen", async () => {
    const { id } = await buchhaltung.createAsset(actor, vertippt);
    await expect(buchhaltung.updateAsset(actor, id, { name: "Laptop", acquisitionDate: "9999-06-01", openingDate: "9999-06-01" })).rejects.toThrow(
      "Anschaffungsdatum: Wähle einen Tag bis zum 31.12.2100.",
    );
    await expect(buchhaltung.updateAsset(actor, id, { name: "Laptop", acquisitionDate: "2026-06-01" })).rejects.toThrow(
      "Erster Tag in Haben: Wähle einen Tag bis zum 31.12.2100.",
    );
    const richtig = await buchhaltung.updateAsset(actor, id, { name: "Laptop", acquisitionDate: "2026-06-01", openingDate: "2026-06-01" });
    expect(richtig.acquisitionDate).toBe("2026-06-01");
    const zweite = await buchhaltung.createAsset(actor, vertippt);
    await buchhaltung.deleteAsset(actor, zweite.id);
    expect((await sql`select name from assets`).map((r) => r.name)).toEqual(["Laptop"]);
  }, 60_000);

  it("Abgang im Jahr 9999: AfA buchen und den Abgang danach berichtigen geht", async () => {
    const { id } = await buchhaltung.createAsset(actor, { ...laptop, disposalDate: "9999-09-01" });
    expect(await buchhaltung.bookDepreciation(actor, 2026, HEUTE)).toEqual({ booked: 1, vehicles: 0 });
    expect((await buchhaltung.listAssets(2026))[0]).toMatchObject({ closing: 60_000, pending: false });
    const richtig = await buchhaltung.updateAsset(actor, id, { name: "Laptop", disposalDate: "2027-03-31" });
    expect(richtig.disposalDate).toBe("2027-03-31");
  }, 60_000);

  it("Vorschau und Übernahme nennen den späten ersten Tag in Haben, auch bei degressiver AfA", async () => {
    const { previewCsvImport, runCsvImport, csvImportOptionsSchema } = await import("../datenimport/csv-import.ts");
    const { previewSevdeskAssets, takeOverSevdeskAssets } = await import("../archiv/sevdesk-anlagen.ts");
    const datei =
      "Bezeichnung;Art;Abschreibung;Anschaffungsdatum;Anschaffungskosten;Nutzungsdauer (Jahre);Restbuchwert\nPresse;Sonstiges;degressiv;01.08.2025;10000;10;9000\n";
    const meldung = "Erster Tag in Haben: Wähle einen Tag bis zum 31.12.2100.";
    const optionen = csvImportOptionsSchema.parse({ kind: "anlagen", stichtag: "9999-01-01" });
    await expect(previewCsvImport(new TextEncoder().encode(datei), optionen)).rejects.toThrow(meldung);
    await expect(runCsvImport(actor, new TextEncoder().encode(datei), optionen)).rejects.toThrow(meldung);
    await expect(previewSevdeskAssets("9999-01-01")).rejects.toThrow(meldung);
    await expect(takeOverSevdeskAssets(actor, "9999-01-01", [{ sevId: "1", kind: "sonstiges" }])).rejects.toThrow(meldung);
  }, 60_000);

  it("geleastes Fahrzeug ab 9999 hält die offene AfA daneben nicht auf", async () => {
    await buchhaltung.createAsset(actor, laptop);
    await buchhaltung.createLeasedVehicle(actor, {
      name: "Leasingwagen",
      listPrice: 4_000_000,
      drive: "elektro",
      rate: 25,
      vat: true,
      leaseStart: "9999-05-01",
      openingDate: null,
      leaseEnd: null,
      note: "",
    });
    expect(await buchhaltung.afaBuchenStand(2026, HEUTE)).toMatchObject({ anlagen: 1, fahrzeuge: [], buchbar: true });
    expect(await buchhaltung.listLeasedVehicles(2026)).toHaveLength(1);
  }, 60_000);

  it("Beleg „Anlagegut“ nennt das Datum, ein gewöhnlicher Beleg mit Jahr 9999 bleibt unbuchbar", async () => {
    await expect(buchen("9999-05-01", "anlage")).rejects.toThrow("Die Anlage käme am 01.05.9999 ins Verzeichnis, möglich ist es bis zum 31.12.2100");
    await expect(buchen("2101-05-01", "anlage")).rejects.toThrow("Die Anlage käme am 01.05.2101 ins Verzeichnis");
    await expect(buchen("9999-05-01", "buero")).rejects.toThrow("Invalid Date");
    expect((await sql`select count(*)::int as n from journal_entries`)[0]?.n).toBe(0);
    expect((await sql`select count(*)::int as n from assets`)[0]?.n).toBe(0);
  }, 60_000);

  it("der Hinweis „Vor dem Buchen“ steht am Belegdatum", async () => {
    const { bookingIssueList } = await import("../belege/index.ts");
    const { document, amounts, positionen } = (await documents.getDocument(await erfassen("9999-05-01", "anlage")))!;
    expect(bookingIssueList(document, amounts, HEUTE, positionen)).toEqual([
      { text: "Die Anlage käme am 01.05.9999 ins Verzeichnis, möglich ist es bis zum 31.12.2100", feld: "documentDate" },
    ]);
    // Erwerb mit später Rechnung: Die Anlage kommt im Monat nach der Lieferung ins Verzeichnis (#2139)
    const erwerb = { ...document, reverseCharge: "ig_erwerb" as const, documentDate: "2101-03-15" };
    const spaet = (serviceFrom: string) =>
      bookingIssueList({ ...erwerb, serviceFrom }, amounts, HEUTE, positionen).filter(({ text }) => text.startsWith("Die Anlage käme"));
    expect(spaet("2100-11-10")).toEqual([]);
    expect(spaet("2101-01-10")).toHaveLength(1);
  }, 60_000);

  it("an einer gebuchten Anlage bleibt die Bezeichnung änderbar", async () => {
    const { id } = await buchhaltung.createAsset(actor, laptop);
    await buchhaltung.bookDepreciation(actor, 2026, HEUTE);
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update assets set acquisition_date = '2206-05-01', opening_date = '2206-05-01' where id = ${id}`;
    });
    expect(await buchhaltung.updateAsset(actor, id, { name: "Laptop alt" })).toMatchObject({ name: "Laptop alt", acquisitionDate: "2206-05-01" });
  }, 60_000);

  it("eine vor #3804 aus einem Beleg gebuchte Anlage behält ihr Datum, die Bezeichnung bleibt änderbar", async () => {
    const id = await buchen("2099-05-01", "anlage");
    const [anlage] = await sql`select id from assets where document_id = ${id}`;
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update assets set acquisition_date = '2206-05-01' where id = ${anlage!.id}`;
    });
    const neu = await buchhaltung.updateAsset(actor, anlage!.id, { name: "Server im Keller", acquisitionDate: "2206-05-01" });
    expect(neu).toMatchObject({ name: "Server im Keller", acquisitionDate: "2206-05-01" });
  }, 60_000);
});
