import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * TDD-Review zu #2353: Verdachte zu „laut KI kein Beleg“ als Tests. Die KI-Auslesung ist gemockt wie in
 * kein-beleg.test.ts; extractDocument stellt die Hinweise des Anbieters vor die aus toFields, das bildet der Mock nach.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46];

describe.skipIf(!testDatabaseUrl)("TDD-Review #2353: laut KI kein Beleg (Postgres)", () => {
  let documents: typeof import("./documents.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false)`;
  }

  type Antwort = import("./extraction.ts").Extraction;

  /** Eine Beilage, aus der die KI trotzdem Nummer, Daten und Beträge gelesen hat (etwa ein Angebot) */
  const beilage = (anders: Partial<Antwort> = {}): Antwort => ({
    lieferant: "Beispiel Lieferant GmbH",
    lieferantUstId: null,
    empfaenger: null,
    empfaengerUstId: null,
    rechnungsnummer: "A-2026-7",
    belegdatum: "2026-10-30",
    leistungVon: "2026-10-01",
    leistungBis: "2026-10-31",
    faelligAm: "2026-11-15",
    waehrung: "EUR",
    istGutschrift: false,
    betraege: [{ steuersatz: "19", netto: "100.00", steuer: "19.00" }],
    brutto: "119.00",
    kategorie: "edv",
    hinweis: "Angebot, keine Rechnung.",
    keinBeleg: true,
    ...anders,
  });

  async function hochladen(ki: Antwort, anbieterHinweise: string[] = []) {
    const fields = extraction.toFields(ki);
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: ki, fields: { ...fields, warnings: [...anbieterHinweise, ...fields.warnings] } });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: `r${seq}.jpg` });
    return id;
  }

  async function zeile(id: string) {
    const [doc] = await sql<
      {
        extraction_error: string | null;
        invoice_number: string;
        document_date: string | null;
        due_date: string | null;
        service_from: string | null;
        service_to: string | null;
        stated_gross: string | null;
        gross: number;
      }[]
    >`select extraction_error, invoice_number, document_date::text, due_date::text, service_from::text, service_to::text, stated_gross,
        gross from documents where id = ${id}`;
    return doc!;
  }

  it("Hinweis des Anbieters, dass nur ein Teil des PDFs ausgelesen wurde, bleibt bei „kein Beleg“ am Beleg", async () => {
    await firma();
    // Steht die Rechnung hinter den ausgelesenen Seiten, sah die KI nur die Beilage davor
    const gekuerzt = "Das PDF hat mehr als 2 Seiten; ausgelesen wurden nur die ersten 2.";
    const id = await hochladen(beilage({ hinweis: "Allgemeine Geschäftsbedingungen." }), [gekuerzt]);
    const doc = await zeile(id);
    expect(doc.extraction_error).toContain("Laut KI kein Beleg: Allgemeine Geschäftsbedingungen.");
    expect(doc.extraction_error).toContain(gekuerzt);
  });

  it("Nummer, Belegdatum, Fälligkeit, Leistungszeitraum und Gesamt laut Beleg einer Beilage werden nicht gespeichert", async () => {
    await firma();
    const doc = await zeile(await hochladen(beilage()));
    expect(doc).toMatchObject({
      invoice_number: "",
      document_date: null,
      due_date: null,
      service_from: null,
      service_to: null,
      stated_gross: null,
      gross: 0,
    });
  });
});
