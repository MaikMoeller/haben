import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { Extraction } from "./extraction.ts";

/*
 * Weitere Steuersätze aus der KI-Auslesung am gespeicherten Beleg (#2805): Der ausgewiesene Satz steht mit seinem Betrag da,
 * gibt aber keinen Vorsteuerabzug frei. Ohne Bestätigung nach § 24 UStG bucht Haben nicht (#696); ausländische Umsatzsteuer
 * ist keine Vorsteuer (UStAE 15.2 Abs. 1 Satz 3). Die Auslesung ist gemockt, geprüft wird der Weg bis zur Buchung.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

describe.skipIf(!testDatabaseUrl)("Weitere Steuersätze aus der KI-Auslesung am Beleg (Postgres, #2805)", () => {
  let belege: typeof import("./index.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    belege = await import("./index.ts");
    extraction = await import("./extraction.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll", kleinunternehmer = false) {
    await leeren(sql)`truncate document_cancellations, vat_returns, journal_lines, journal_entries, document_splits, document_amounts, documents,
      year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', ${versteuerung}, ${kontenrahmen}, ${kleinunternehmer})`;
  }

  type Zeile = [satz: string, netto: string, steuer: string];

  /** Die nächste Auslesung liefert diese Beträge; je Betrag eine Belegzeile */
  function kiAntwortet(zeilen: Zeile[], brutto: string | null) {
    const ki: Extraction = {
      lieferant: "Musterhandel",
      lieferantUstId: null,
      empfaenger: null,
      empfaengerUstId: null,
      rechnungsnummer: `R-${++seq}`,
      belegdatum: "2026-09-30",
      faelligAm: null,
      waehrung: "EUR",
      istGutschrift: false,
      betraege: zeilen.map(([steuersatz, netto, steuer]) => ({ steuersatz, netto, steuer, vorzeichen: "plus" })) as Extraction["betraege"],
      positionen: zeilen.map(([steuersatz, netto], i) => ({ beschreibung: `Ware ${i + 1}`, steuersatz, netto })) as Extraction["positionen"],
      brutto,
      kategorie: "wareneinkauf",
      hinweis: null,
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: extraction.toFields(ki) });
  }

  /** Hochgeladen und von der KI mit diesen Beträgen ausgelesen */
  async function ausgelesen(zeilen: Zeile[], brutto: string | null) {
    kiAntwortet(zeilen, brutto);
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 28, 5, seq]);
    const { id } = await belege.uploadDocument(actor, { bytes, filename: `beleg-${seq}.jpg` });
    return { id, ...(await belege.getDocument(id))! };
  }

  const buchungen = async () => (await sql`select count(*)::int as n from journal_entries`)[0]!.n;

  for (const [kontenrahmen, versteuerung] of [
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const) {
    it(`${kontenrahmen}/${versteuerung}: 20 % aus der Auslesung stehen am Beleg und werden ohne Bestätigung nicht gebucht`, async () => {
      await firma(kontenrahmen, versteuerung);
      const { id, document, amounts, positionen } = await ausgelesen([["20", "100.00", "20.00"]], "120.00");
      expect(amounts.map((a) => [a.taxRate, a.net, a.tax])).toEqual([[2000, 10_000, 2000]]);
      expect(positionen.map((p) => [p.description, p.taxRate, p.net, p.tax])).toEqual([["Ware 1", 2000, 10_000, 2000]]);
      expect(document).toMatchObject({ status: "neu", extractionStatus: "fertig", averageTaxRateApplies: false, statedGross: 12_000 });
      expect(document.extractionError).toMatch(
        /^20\u00a0%: Vorsteuer gibt es nur, wenn .* dann setz den Haken unter den Positionen\. .* entferne in den Summen die Zeile zu 20\u00a0%$/,
      );
      await expect(belege.bookDocument(actor, id)).rejects.toThrow(/20\u00a0%: Bestätige den Durchschnittssatz nach § 24 UStG/);
      expect(await buchungen()).toBe(0);
      expect((await belege.getDocument(id))!.document.status).toBe("neu");
    }, 60_000);
  }

  it("vier weitere Sätze bleiben getrennt am Beleg; mehr als einen eigenen Satz bucht Haben nicht", async () => {
    await firma("SKR03", "ist");
    const saetze: Zeile[] = [
      ["20", "100.00", "20.00"],
      ["10", "100.00", "10.00"],
      ["13", "100.00", "13.00"],
      ["4.9", "100.00", "4.90"],
    ];
    const { id, document, amounts } = await ausgelesen(saetze, "447.90");
    expect(amounts.map((a) => [a.taxRate, a.net, a.tax])).toEqual([
      [2000, 10_000, 2000],
      [1300, 10_000, 1300],
      [1000, 10_000, 1000],
      [490, 10_000, 490],
    ]);
    expect(document).toMatchObject({ net: 40_000, tax: 4790, gross: 44_790, statedGross: 44_790 });
    await expect(belege.bookDocument(actor, id)).rejects.toThrow("Höchstens ein eigener Satz je Beleg");
    expect(await buchungen()).toBe(0);
  }, 60_000);

  it("ein unleserlicher Satz lässt den Beleg ohne Beträge und mit Hinweis stehen", async () => {
    await firma("SKR03", "ist");
    const { id, document, amounts } = await ausgelesen([["", "100.00", "19.00"]], "119.00");
    expect(amounts).toEqual([]);
    expect(document).toMatchObject({ status: "neu", net: 0, tax: 0, statedGross: 11_900 });
    expect(document.extractionError).toContain(
      "Steuersatz nicht lesbar: netto 100,00\u00a0€, Steuer 19,00\u00a0€. Lies ihn am Beleg ab und ergänze die Position mit diesem Satz",
    );
    await expect(belege.bookDocument(actor, id)).rejects.toThrow("Beträge fehlen");
    expect(await buchungen()).toBe(0);
  }, 60_000);

  it("Kleinunternehmer: kein Rat zu einem Haken, den das Formular nicht zeigt; gebucht wird ohne ihn", async () => {
    await firma("SKR03", "ist", true);
    const { id, document } = await ausgelesen([["7.8", "100.00", "7.80"]], "107.80");
    expect(document.extractionError).toMatch(/^7,8\u00a0%: Vorsteuer gibt es nur, wenn .* \(§\u00a024 UStG\)\. Ausländische Umsatzsteuer/);
    expect(document.extractionError).not.toContain("Haken");
    await belege.bookDocument(actor, id);
    expect((await belege.getDocument(id))!.document.status).toBe("gebucht");
  }, 60_000);

  it("ohne Vorsteuerabzug laut Angabe am Beleg fehlt der Rat zum Haken nach neuem Auslesen", async () => {
    await firma("SKR03", "ist");
    const { id, document } = await ausgelesen([["7.8", "100.00", "7.80"]], "107.80");
    expect(document.extractionError).toContain("setz den Haken");
    await sql`update documents set vorsteuer_anteil = 0 where id = ${id}`;
    kiAntwortet([["7.8", "100.00", "7.80"]], "107.80");
    await (await belege.reextractQueued(actor, id)).work;
    const neu = (await belege.getDocument(id))!.document;
    expect(neu.extractionError).toMatch(/^7,8\u00a0%: Vorsteuer gibt es nur/);
    expect(neu.extractionError).not.toContain("Haken");
  }, 60_000);

  it("fehlt ein Satz und liest die KI kein Gesamt, hält das Buchen trotzdem am fehlenden Betrag an", async () => {
    await firma("SKR03", "ist");
    const { id, document, amounts } = await ausgelesen(
      [
        ["19", "50.00", "9.50"],
        ["", "30.00", "2.10"],
      ],
      null,
    );
    expect(amounts.map((a) => [a.taxRate, a.net, a.tax])).toEqual([[1900, 5000, 950]]);
    expect(document.statedGross).toBe(9160);
    // Gerechnet, nicht abgelesen: Das Formular markiert es nicht als „so ausgelesen“, die Steuer zu 19 % schon
    expect(belege.lautBelegGelesen(document.extraction)).toMatchObject({ gesamt: null, steuer: { 1900: 950 } });
    // Dieselbe Prüfung wie im Formular (formularPruefung)
    const { belegBuchungsvorschau, belegMitVersionBuchen } = await import("./beleg-freigabe.ts");
    const vorschau = (await belegBuchungsvorschau(id))!;
    expect(vorschau).toMatchObject({ problem: expect.stringContaining("32,10\u00a0€ sind noch nicht verteilt") });
    expect(await belegMitVersionBuchen(actor, id, vorschau.version, {})).toMatchObject({ ok: false });
    expect(await buchungen()).toBe(0);
  }, 60_000);

  it("19 % bucht wie bisher ohne Bestätigung", async () => {
    await firma("SKR04", "soll");
    const { id, document } = await ausgelesen([["19", "100.00", "19.00"]], "119.00");
    expect(document.extractionError).toBeNull();
    expect(belege.lautBelegGelesen(document.extraction)).toMatchObject({ gesamt: 11_900 });
    await belege.bookDocument(actor, id);
    expect(await sql`select account, debit::int, credit::int from journal_lines order by account`).toEqual([
      { account: "1406", debit: 1900, credit: 0 },
      { account: "3300", debit: 0, credit: 11_900 },
      { account: "5200", debit: 10_000, credit: 0 },
    ]);
  }, 60_000);
});
