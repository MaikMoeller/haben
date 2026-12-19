import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";

/*
 * Nachzug zu #3005: zwei Fälle am Rand der Abrechnung, die keine neue Sperre bekommen.
 * Ein Beleg über 0,00 € darf als Entwurf stehen; Buchen hält schon heute mit „Beträge fehlen“ an.
 * Eine Abrechnung mit mehreren Kategorien hält beim Buchen an und nennt den Grund samt Weg.
 * Alle Beträge hier sind erfunden.
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

describe.skipIf(!testDatabaseUrl)("Abrechnung: Entwurf und Sperren am Rand (Postgres, #3005)", () => {
  let documents: typeof import("./index.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./index.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma() {
    await leeren(sql)`truncate document_cancellations, vat_returns, write_offs, allocations, cash_entries, asset_depreciations, assets,
      journal_lines, journal_entries, document_splits, document_amounts, documents, exchange_rates, year_closings, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, kleinunternehmer, private_shares)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', false, '{}'::jsonb)`;
  }

  type Eingabe = Parameters<typeof documents.updateDocument>[2];
  type Merker = NonNullable<Eingabe["abrechnung"]>;

  /** Kostenposition der Aufstellung: Netto zu 19 %, eine Steuer trägt sie nicht (die Beträge sind die Differenz) */
  const kostenposition = (net: number, category: "miete" | "sonstiges" = "miete") => ({
    category,
    ownAccountId: null,
    taxRate: 1900,
    net,
    tax: null,
    description: "",
    parentId: null,
  });

  /** Lädt einen Beleg hoch und speichert ihn mit der Aufstellung und dem Abrechnungsmerker als Entwurf */
  async function entwurf(positionen: Eingabe["positions"], abrechnung: Merker) {
    seq++;
    const fields = {
      supplierName: "Beispiel Hausverwaltung",
      supplierUstId: "",
      invoiceNumber: `AW-N${seq}`,
      documentDate: "2026-11-04",
      dueDate: null,
      category: null,
      ownAccountId: null,
      payment: "bank" as const,
      note: "",
      privateShare: 0,
      reverseCharge: null,
      currency: "EUR" as const,
      exchangeRate: null,
      positions: positionen,
      amounts: [],
      statedGross: null,
      abrechnung,
    };
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
      extraction: { quelle: "test" } as unknown as import("./extraction.ts").Extraction,
      fields: { ...fields, warnings: [] } as unknown as import("./extraction.ts").ExtractedFields,
    });
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 88, seq % 256]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `nachzug-${seq}.jpg` });
    await documents.updateDocument(actor, id, fields as Eingabe);
    return id;
  }

  it("Beleg über 0,00 €: der Entwurf bleibt stehen, Buchen hält mit „Beträge fehlen“ an", async () => {
    await firma();
    // Aufwand 119,00 €, Zahlungen 119,00 €: die Differenz ist 0,00 €. Der Entwurf speichert die leere Differenz;
    // eine neue Sperre beim Anlegen gibt es nicht, Buchen hält am bestehenden „Beträge fehlen“ an (#3005).
    const id = await entwurf([kostenposition(10_000)], {
      aufwand: 11_900,
      zahlungen: [11_900],
      saldo: 0,
      kostensumme: 11_900,
      betrag: 0,
    });
    const geladen = (await documents.getDocument(id))!;
    expect(geladen).not.toBeNull();
    expect(geladen.document.gross).toBe(0);
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen)).toContain("Beträge fehlen");
    await expect(documents.bookDocument(actor, id)).rejects.toThrow(/Beträge fehlen/);
  }, 30_000);

  it("mehrere Kategorien in einer Abrechnung: der Entwurf bleibt stehen, Buchen hält mit der Meldung an", async () => {
    await firma();
    const id = await entwurf([kostenposition(10_000, "miete"), kostenposition(5_000, "sonstiges")], {
      aufwand: 17_850,
      zahlungen: [10_000],
      saldo: 7_850,
      kostensumme: 17_850,
      betrag: 7_850,
    });
    const geladen = (await documents.getDocument(id))!;
    expect(geladen).not.toBeNull();
    expect(documents.bookingIssues(geladen.document, geladen.amounts, today(), geladen.positionen)).toContain(
      "Bei einer Abrechnung bucht die Differenz auf eine Kontierung (Kategorie, eigenes Konto, Kostenstelle); die Positionen tragen mehrere. Lege für jede Kontierung einen Beleg an",
    );
    await expect(documents.bookDocument(actor, id)).rejects.toThrow(
      "Bei einer Abrechnung bucht die Differenz auf eine Kontierung (Kategorie, eigenes Konto, Kostenstelle); die Positionen tragen mehrere. Lege für jede Kontierung einen Beleg an",
    );
  }, 30_000);
});
