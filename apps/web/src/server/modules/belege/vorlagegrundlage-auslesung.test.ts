import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Wird ein Beleg während der laufenden KI-Auslesung zur Vorlagegrundlage (#3386, etwa parallel als „kein Buchungsbeleg“
 * abgelegt), bricht applyFields ab. Die Auslesung muss trotzdem enden: nicht auf „läuft“ und ohne Warteschlangenplatz,
 * sonst bleibt der Beleg in der Oberfläche bis Neustart/Fortsetzen gesperrt; die gespeicherte Auslesung bleibt stehen.
 * Dasselbe gilt für einen wartenden Beleg ohne Auslesung, der vor dem Auslesen abgelegt wird (Status „keine“).
 */

vi.mock("./extraction.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./extraction.ts")>();
  return { ...original, extractionAvailable: vi.fn(() => true), extractDocument: vi.fn() };
});

const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46];

describe.skipIf(!testDatabaseUrl)("Vorlagegrundlage während der Auslesung (Postgres, #3386)", () => {
  let documents: typeof import("./documents.ts");
  let ablegen: typeof import("./ablegen.ts");
  let extraction: typeof import("./extraction.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let seq = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    documents = await import("./documents.ts");
    ablegen = await import("./ablegen.ts");
    extraction = await import("./extraction.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_cancellations, document_splits, document_amounts, documents, recurring_documents, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'ist', 'SKR03')`;
  });

  const antwort = (lieferant: string): import("./extraction.ts").Extraction => ({
    lieferant,
    lieferantUstId: null,
    empfaenger: null,
    empfaengerUstId: null,
    rechnungsnummer: `R-${++seq}`,
    belegdatum: "2026-10-30",
    faelligAm: null,
    waehrung: "EUR",
    istGutschrift: false,
    betraege: [{ steuersatz: "19" as const, netto: "100.00", steuer: "19.00" }],
    brutto: "119.00",
    kategorie: "edv" as const,
    hinweis: null,
  });

  /** Die laufende Auslesung: der Beleg wird von einem zweiten Zugriff als „kein Buchungsbeleg“ abgelegt */
  async function ablegenWaehrendAuslesung(id: string) {
    await ablegen.ablegenDocument(actor, id);
  }

  /** Antwort mit dem Hinweis „angekündigter Abschlag“ (#3298), damit der Beleg als Vorlagegrundlage gilt */
  const hinweis = (lieferant: string): import("./extraction.ts").Extraction => ({
    ...antwort(lieferant),
    rechnungsnummer: "R-1",
    vertragsnummer: [],
    kuenftigeForderung: false,
    abschlagszahlung: true,
    keinBeleg: false,
  });

  /** Ein Dauerbeleg mit derselben Datei, wie ihn das Formular speichert */
  async function vorlageAnlegen(sha256: string) {
    await sql`
      insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values ('Abschlag', 'Nordlicht', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', ${sha256}, 'vertrag.pdf', 'application/pdf', 100)`;
  }

  it("ein während der Auslesung abgelegter Beleg bleibt nicht auf „läuft“ und übernimmt keine Auslesedaten", async () => {
    vi.mocked(extraction.extractDocument).mockImplementationOnce(async () => {
      // Der Beleg steht in der Warteschlange schon auf „läuft“; parallel wird er abgelegt
      const [laufend] = await sql<{ id: string }[]>`select id from documents where extraction_status = 'laeuft'`;
      await ablegenWaehrendAuslesung(laufend!.id);
      const ki = antwort("Beispiel Lieferant GmbH");
      return { extraction: ki, fields: extraction.toFields(ki) };
    });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: "vertrag.jpg" });

    const [row] = await sql<
      {
        extraction_status: string;
        extraction_queue_position: string | null;
        extraction: unknown;
        supplier_name: string | null;
        abgelegt_am: string | null;
      }[]
    >`select extraction_status::text, extraction_queue_position, extraction, supplier_name, abgelegt_am::text
      from documents where id = ${id}`;
    expect(row).toMatchObject({ extraction_status: "keine", extraction_queue_position: null, extraction: null, supplier_name: "" });
    expect(row!.abgelegt_am).not.toBeNull();
    expect((await documents.getDocument(id))!.document).toMatchObject({ extractionStatus: "keine", extractionQueuePosition: null });
  });

  it("„Mit KI neu auslesen“ an einem inzwischen abgelegten Beleg lässt die gespeicherte Auslesung stehen und beendet die Auslesung", async () => {
    const erste = antwort("Erster Lieferant");
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: erste, fields: extraction.toFields(erste) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: "rechnung.jpg" });
    const [vorher] = await sql<{ extraction: Record<string, unknown>; supplier_name: string | null }[]>`
      select extraction, supplier_name from documents where id = ${id}`;
    expect(vorher!.supplier_name).toBe("Erster Lieferant");

    // Der Beleg ist noch offen, „Mit KI neu auslesen“ wird eingereiht; während der Lauf läuft, wird er abgelegt
    vi.mocked(extraction.extractDocument).mockImplementationOnce(async () => {
      await ablegenWaehrendAuslesung(id);
      const ki = antwort("Zweiter Lieferant");
      return { extraction: ki, fields: extraction.toFields(ki) };
    });
    const { queued, work } = await documents.queueExtraction(actor, [id], { first: true });
    expect(queued).toBe(1);
    await work;

    const [nachher] = await sql<
      {
        extraction_status: string;
        extraction_queue_position: string | null;
        extraction: Record<string, unknown>;
        supplier_name: string | null;
        abgelegt_am: string | null;
      }[]
    >`select extraction_status::text, extraction_queue_position, extraction, supplier_name, abgelegt_am::text
      from documents where id = ${id}`;
    expect(nachher).toMatchObject({
      extraction_status: "fertig",
      extraction_queue_position: null,
      extraction: vorher!.extraction,
      supplier_name: "Erster Lieferant",
    });
    expect(nachher!.abgelegt_am).not.toBeNull();
  });

  it("ein wartender Beleg wird nicht neu ausgelesen, wenn inzwischen eine Vorlage mit derselben Datei besteht", async () => {
    const erste = hinweis("Erster Lieferant");
    vi.mocked(extraction.extractDocument).mockClear();
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: erste, fields: extraction.toFields(erste) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: "abschlag.jpg" });
    const [vorher] = await sql<{ sha256: string; extraction: Record<string, unknown>; supplier_name: string }[]>`
      select sha256, extraction, supplier_name from documents where id = ${id}`;
    expect(vorher!.supplier_name).toBe("Erster Lieferant");

    // Angehalten eingereiht: Der Beleg wartet mit seiner bisherigen Auslesung am Beleg
    await sql`update company set extraction_paused = true where id = 1`;
    try {
      expect((await documents.queueExtraction(actor, [id], { first: true })).queued).toBe(1);
      const [wartend] = await sql<{ extraction_status: string }[]>`select extraction_status::text from documents where id = ${id}`;
      expect(wartend).toMatchObject({ extraction_status: "wartet" });
      // Inzwischen entsteht ein Dauerbeleg mit derselben Datei: Der Beleg ist „In Vorlage übernommen“
      await vorlageAnlegen(vorher!.sha256);
      vi.mocked(extraction.extractDocument).mockClear();
      await sql`update company set extraction_paused = false where id = 1`;
      await documents.resumeExtractionQueue();

      const [nachher] = await sql<
        { extraction_status: string; extraction_queue_position: string | null; extraction: Record<string, unknown>; supplier_name: string }[]
      >`select extraction_status::text, extraction_queue_position, extraction, supplier_name from documents where id = ${id}`;
      expect(nachher).toMatchObject({ extraction_status: "fertig", extraction_queue_position: null, supplier_name: "Erster Lieferant" });
      expect(nachher!.extraction).toEqual(vorher!.extraction);
      expect(vi.mocked(extraction.extractDocument)).not.toHaveBeenCalled();
    } finally {
      await sql`update company set extraction_paused = false where id = 1`;
    }
  });

  it("eine laufende Neuauslesung wird bei einer inzwischen entstandenen Vorlage nicht gespeichert", async () => {
    const erste = hinweis("Erster Lieferant");
    vi.mocked(extraction.extractDocument).mockClear();
    vi.mocked(extraction.extractDocument).mockResolvedValueOnce({ extraction: erste, fields: extraction.toFields(erste) });
    const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: "abschlag.jpg" });
    const [vorher] = await sql<{ sha256: string; extraction: Record<string, unknown>; supplier_name: string }[]>`
      select sha256, extraction, supplier_name from documents where id = ${id}`;

    // Während die Auslesung läuft, entsteht ein Dauerbeleg mit derselben Datei
    vi.mocked(extraction.extractDocument).mockImplementationOnce(async () => {
      await vorlageAnlegen(vorher!.sha256);
      const ki = hinweis("Zweiter Lieferant");
      return { extraction: ki, fields: extraction.toFields(ki) };
    });
    const { queued, work } = await documents.queueExtraction(actor, [id], { first: true });
    expect(queued).toBe(1);
    await work;

    const [nachher] = await sql<
      { extraction_status: string; extraction_queue_position: string | null; extraction: Record<string, unknown>; supplier_name: string }[]
    >`select extraction_status::text, extraction_queue_position, extraction, supplier_name from documents where id = ${id}`;
    expect(nachher).toMatchObject({ extraction_status: "fertig", extraction_queue_position: null, supplier_name: "Erster Lieferant" });
    expect(nachher!.extraction).toEqual(vorher!.extraction);
  });

  it("ein wartender Beleg ohne Auslesung, der vor dem Auslesen abgelegt wird, bleibt ohne Auslesung und ohne Fehler", async () => {
    await sql`update company set extraction_paused = true where id = 1`;
    try {
      vi.mocked(extraction.extractDocument).mockClear();
      // Angehalten eingereiht: Der Beleg wartet mit leerer Auslesung
      const { id } = await documents.uploadDocument(actor, { bytes: new Uint8Array([...JPEG, ++seq]), filename: "vertrag.jpg" });
      const [wartend] = await sql<{ extraction_status: string; extraction: unknown }[]>`
        select extraction_status::text, extraction from documents where id = ${id}`;
      expect(wartend).toMatchObject({ extraction_status: "wartet", extraction: null });

      // Inzwischen abgelegt (also Vorlagegrundlage), bevor ein Arbeiter ihn ausliest
      await ablegen.ablegenDocument(actor, id);
      await sql`update company set extraction_paused = false where id = 1`;
      await documents.resumeExtractionQueue();

      const [nachher] = await sql<
        { extraction_status: string; extraction_queue_position: string | null; extraction: unknown; extraction_error: string | null }[]
      >`select extraction_status::text, extraction_queue_position, extraction, extraction_error from documents where id = ${id}`;
      expect(nachher).toMatchObject({ extraction_status: "keine", extraction_queue_position: null, extraction: null, extraction_error: null });
      expect(vi.mocked(extraction.extractDocument)).not.toHaveBeenCalled();
    } finally {
      await sql`update company set extraction_paused = false where id = 1`;
    }
  });
});
