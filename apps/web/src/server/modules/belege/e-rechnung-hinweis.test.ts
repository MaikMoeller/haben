import { computeInvoiceTotals } from "@haben/core";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { dateiAngaben, istERechnung } from "./auslesung-merker.ts";
import { mitKontierung } from "./test-kontierung.ts";

/*
 * Was der Hinweis zur E-Rechnung am Beleg vom Server braucht (#4058): ob die Datei eine E-Rechnung ist, auch nach „Mit KI
 * neu auslesen“, und der Vermerk am Lieferanten. Buchung und Vorsteuer bleiben mit und ohne Vermerk gleich. Alles erfunden.
 */
const ai = vi.hoisted(() => ({ enabled: false }));
vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: () => ai.enabled, extractDocument: vi.fn() };
});

describe("istERechnung", () => {
  const doc = { extractedBy: null, mimeType: "application/pdf", extraction: null };
  it("gilt für ausgelesene E-Rechnungen und jede XML-Datei, nicht für ein PDF von Hand oder aus der KI", () => {
    expect(istERechnung({ ...doc, extractedBy: "zugferd" })).toBe(true);
    expect(istERechnung({ ...doc, extractedBy: "xrechnung" })).toBe(true);
    expect(istERechnung({ ...doc, mimeType: "application/xml" })).toBe(true);
    expect(istERechnung(doc)).toBe(false);
    expect(istERechnung({ ...doc, extractedBy: "ki", extraction: { keinBeleg: false } })).toBe(false);
  });
});

describe.skipIf(!testDatabaseUrl)("E-Rechnung am Beleg (Postgres, #4058)", () => {
  let documents: typeof import("./documents.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  const actor = "e-rechnung";

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);
  afterEach(() => vi.useRealTimers());
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, document_amounts, document_splits, documents, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'soll', 'SKR03')`;
  });

  /** Ein ZUGFeRD-PDF über 2.380,00 € */
  async function zugferd(number: string): Promise<Uint8Array> {
    const dokumente = await import("@haben/dokumente");
    const lines = [{ description: "Regale", quantity: 1000, unit: "Stk." as const, unitPrice: 200_000, taxRate: 1900 as const }];
    const { pdf } = await dokumente.buildEInvoice({
      kind: "rechnung",
      format: "zugferd",
      number,
      issueDate: "2027-03-15",
      dueDate: "2027-03-29",
      paymentTermDays: 14,
      currency: "EUR",
      seller: {
        name: "Bürobedarf Schmidt KG",
        strasse: "Gewerbering 7",
        plz: "93053",
        ort: "Regensburg",
        land: "DE",
        email: "rechnung@schmidt.example",
        ustId: "DE123475223",
        iban: "DE89370400440532013000",
      },
      buyer: { name: "Testfirma", strasse: "Musterstraße 1", plz: "93047", ort: "Regensburg", land: "DE", email: "a@b.example" },
      lines: lines.map((l, i) => ({ ...l, position: i + 1, net: l.unitPrice })),
      totals: computeInvoiceTotals(lines),
    });
    return pdf;
  }
  const jpg = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, n]);
  const angaben = async (id: string) => dateiAngaben((await documents.getDocument(id))!.document);
  const istE = async (id: string) => (await angaben(id)).eRechnung;

  it("ein ZUGFeRD-PDF bleibt eine E-Rechnung, auch wenn die KI es zweimal neu ausliest", async () => {
    const bytes = await zugferd("BS-2027-031");
    const { girocodeLesen } = await import("./girocode-lesen.ts");
    expect(await girocodeLesen(bytes, "pdf")).toMatchObject({ iban: "DE89370400440532013000" });
    const { id } = await documents.uploadDocument(actor, { bytes, filename: "schmidt.pdf" });
    const doc = (await documents.getDocument(id))!.document;
    expect(istERechnung(doc)).toBe(true);
    expect(doc.extraction).not.toHaveProperty("girocode");

    const extraction = await import("./extraction.ts");
    ai.enabled = true;
    try {
      for (const nummer of ["KI-1", "KI-2"]) {
        vi.mocked(extraction.extractDocument).mockResolvedValueOnce({
          extraction: { source: "test" } as unknown as import("./extraction.ts").Extraction,
          fields: {
            supplierName: "Bürobedarf Schmidt KG",
            supplierUstId: "",
            invoiceNumber: nummer,
            documentDate: "2027-03-15",
            dueDate: null,
            currency: "EUR",
            category: "buero",
            amounts: [{ taxRate: 1900, net: 200_000, tax: 38_000 }],
            warnings: [],
          },
        });
        await (await documents.queueExtraction(actor, [id], { first: true })).work;
        const { document } = (await documents.getDocument(id))!;
        expect(document).toMatchObject({ extractedBy: "ki", invoiceNumber: nummer });
        expect(istERechnung(document)).toBe(true);
      }
      // Storniert und neu erfasst: dieselbe Datei
      const { cancelDocument, reenterDocument } = await import("./cancellation.ts");
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-04-01T10:00:00Z") });
      await documents.bookDocument(actor, id);
      await cancelDocument(actor, id, { reason: "Falsche Kategorie" }, "2027-04-01");
      const neu = await reenterDocument(actor, id);
      const { document } = (await documents.getDocument(neu))!;
      expect(document.extraction).toBeNull();
      expect(await dateiAngaben(document)).toMatchObject({ eRechnung: true });
    } finally {
      ai.enabled = false;
    }
  }, 60_000);

  it("auch die neue Datei eines duplizierten Belegs erkennt Haben als E-Rechnung, ein Foto nicht", async () => {
    const { duplicateDocument } = await import("./duplizieren.ts");
    const { id } = await documents.uploadDocument(actor, { bytes: await zugferd("BS-1"), filename: "a.pdf" });
    const neu = await duplicateDocument(actor, id, { bytes: await zugferd("BS-2"), filename: "b.pdf" });
    expect(await istE(neu.id)).toBe(true);
    const foto = await duplicateDocument(actor, id, { bytes: jpg(1), filename: "c.jpg" });
    expect(await istE(foto.id)).toBe(false);
  }, 60_000);

  it("ein neu erfasstes Foto bleibt ein Foto, auch mit einer E-Rechnung im Bestand", async () => {
    await documents.uploadDocument(actor, { bytes: await zugferd("BS-1"), filename: "a.pdf" });
    const { id } = await documents.uploadDocument(actor, { bytes: jpg(1), filename: "foto.jpg" });
    const { id: alt } = await documents.uploadDocument(actor, { bytes: jpg(2), filename: "alt.jpg" });
    await sql`update documents set replaces_document_id = ${alt} where id = ${id}`;
    expect(await istE(id)).toBe(false);
  }, 60_000);

  it("ein Beleg aus einem Dauerbeleg bleibt es für den Hinweis auch neu erfasst: Die Datei ist derselbe Vertrag", async () => {
    const [vorlage] = await sql`insert into recurring_documents(name, status, supplier_name, amounts, recurrence, anchor_day, start_date, next_date)
      values ('Büromiete', 'pausiert', 'Hafen Immobilien GmbH', '[]'::jsonb, 'P1M', 1, '2027-01-01', '2027-02-01') returning id`;
    const { id } = await documents.uploadDocument(actor, { bytes: jpg(1), filename: "vertrag.jpg" });
    expect(await angaben(id)).toEqual({ eRechnung: false, ausDauerbeleg: false, ausgang: false });
    await sql`update documents set recurring_document_id = ${vorlage!.id}, recurring_period = '2027-01-01' where id = ${id}`;
    expect(await angaben(id)).toEqual({ eRechnung: false, ausDauerbeleg: true, ausgang: false });
    const { document } = (await documents.getDocument(id))!;
    // Wie reenterDocument den neuen Beleg anlegt: dieselbe Datei, der Verweis auf den alten, ohne Dauerbeleg
    const neu = { ...document, id: crypto.randomUUID(), recurringDocumentId: null, replacesDocumentId: id };
    expect(await dateiAngaben(neu)).toEqual({ eRechnung: false, ausDauerbeleg: true, ausgang: false });
  }, 60_000);

  it("die erkannte eigene Rechnung und Gutschrift bleiben es neu erfasst, bis eine neue Auslesung es anders sieht", async () => {
    for (const [n, merker] of [
      [1, "eigeneRechnung"],
      [2, "gutschrift"],
    ] as const) {
      const { id } = await documents.uploadDocument(actor, { bytes: jpg(n), filename: `${merker}.jpg` });
      await sql`update documents set extraction = jsonb_build_object(${merker}::text, true) where id = ${id}`;
      expect((await angaben(id)).ausgang).toBe(true);
      const { document } = (await documents.getDocument(id))!;
      // Wie reenterDocument den neuen Beleg anlegt: dieselbe Datei, der Verweis auf den alten, ohne Auslesung
      const neu = { ...document, id: crypto.randomUUID(), replacesDocumentId: id, extraction: null };
      expect((await dateiAngaben(neu)).ausgang).toBe(true);
      expect((await dateiAngaben({ ...neu, extraction: { keinBeleg: false } })).ausgang).toBe(false);
    }
  }, 60_000);

  it("zählt beim zweiten Neu erfassen die jüngste Auslesung, nicht eine überholte davor", async () => {
    const { id: a } = await documents.uploadDocument(actor, { bytes: jpg(7), filename: "a.jpg" });
    const { id: b } = await documents.uploadDocument(actor, { bytes: jpg(8), filename: "b.jpg" });
    await sql`update documents set extraction = '{"eigeneRechnung": true}'::jsonb where id = ${a}`;
    await sql`update documents set extraction = '{"keinBeleg": false}'::jsonb, replaces_document_id = ${a},
      sha256 = (select sha256 from documents where id = ${a}) where id = ${b}`;
    const { document } = (await documents.getDocument(b))!;
    const c = { ...document, id: crypto.randomUUID(), replacesDocumentId: b, extraction: null };
    expect((await dateiAngaben(c)).ausgang).toBe(false);
    // Hat die Zwischenstufe keine Auslesung, gilt die davor
    await sql`update documents set extraction = null where id = ${b}`;
    expect((await dateiAngaben(c)).ausgang).toBe(true);
  }, 60_000);

  it("Land, PLZ, Gebiet und Vermerk des Lieferanten kommen auch mit, wenn er archiviert ist", async () => {
    const { id } = await stammdaten.createContact(actor, {
      ...{ kundennummer: "", name: "Inselbedarf", strasse: "Weg 7", plz: "27498", ort: "Helgoland", land: "DE", ustId: "", iban: "", leitwegId: "" },
      ...{ defaultFormat: null, isCustomer: false, isSupplier: true, vatTerritory: "helgoland", eInvoiceExemption: "kleinunternehmer" },
    });
    const angaben = { id, land: "DE", plz: "27498", vatTerritory: "helgoland", eInvoiceExemption: "kleinunternehmer" };
    expect(await stammdaten.listSupplierChoicesWithEInvoice()).toEqual([expect.objectContaining(angaben)]);
    await stammdaten.setContactArchived(actor, id, true);
    expect(await stammdaten.listSupplierChoicesWithEInvoice()).toEqual([]);
    expect(await stammdaten.eInvoiceSupplier(id)).toEqual(angaben);
    expect(await stammdaten.eInvoiceSupplier(null)).toBeNull();
  });

  it("der Vermerk kommt mit der Lieferantenauswahl und ändert weder Buchung noch Vorsteuer", async () => {
    // Ein Beleg, an dem der Hinweis steht: Gebucht wird erst, wenn das Belegdatum erreicht ist
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-04-01T10:00:00Z") });
    const kontakt = { kundennummer: "", name: "Bürobedarf Schmidt KG", strasse: "Gewerbering 7", plz: "93053", ort: "Regensburg", land: "DE" };
    const eingabe = { ...kontakt, ustId: "", iban: "", leitwegId: "", defaultFormat: null, isCustomer: false, isSupplier: true };
    const { id: contactId } = await stammdaten.createContact(actor, eingabe);
    const buchen = async (nummer: string) => {
      const { id } = await documents.uploadDocument(actor, {
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, nummer.length]),
        filename: `${nummer}.jpg`,
      });
      const kopf = { supplierName: kontakt.name, supplierUstId: "", supplierContactId: contactId, invoiceNumber: nummer };
      const daten = { documentDate: "2027-03-15", dueDate: null, serviceFrom: null, serviceTo: null };
      await documents.updateDocument(
        actor,
        id,
        mitKontierung({
          ...{ ...kopf, ...daten, category: "buero", payment: "bank", note: "", reverseCharge: null, currency: "EUR" },
          amounts: [{ taxRate: 1900, net: 200_000, tax: 38_000 }],
        }),
      );
      await documents.bookDocument(actor, id);
      return sql`select l.account, l.debit, l.credit from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_id = ${id} order by l.account, l.debit`;
    };
    const auswahl = async () => (await stammdaten.listSupplierChoicesWithEInvoice()).find((c) => c.id === contactId);

    expect(await auswahl()).toMatchObject({ land: "DE", vatTerritory: null, eInvoiceExemption: null });
    const ohne = await buchen("A");
    const vorsteuer = await documents.inputTaxForPeriod({ year: 2027, month: 3 } as never);
    expect(vorsteuer).toBe(38_000);
    await stammdaten.updateContact(actor, contactId, { ...eingabe, eInvoiceExemption: "uebergang_2027" });
    expect(await auswahl()).toMatchObject({ eInvoiceExemption: "uebergang_2027" });
    expect(await buchen("AB")).toEqual(ohne);
    expect(await documents.inputTaxForPeriod({ year: 2027, month: 3 } as never)).toBe(2 * vorsteuer);
  }, 60_000);
});
