import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../test-db.ts";

// Der Test führt den Handler von getOverview aus und ersetzt die HTTP-Laufzeit.
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({
    middleware: () => ({
      validator: () => ({ handler: (handler: unknown) => handler }),
      handler: (handler: unknown) => handler,
    }),
  }),
}));
vi.mock("../middleware.ts", () => ({ authMiddleware: {} }));

/*
 * Die Übersicht zählt die offenen Belege selbst über getOverview (#3401): der Wert muss zur Zählung über
 * countDocuments({ status: "neu" }) und zur Zahl „offen“ der Liste unter „Zu prüfen“ passen. Die Fixturen tragen
 * auch die beiden Vorlagegrundlagen mit Status „neu“ (abgelegt und in Vorlage übernommen, #3298): zählen sie mit,
 * wird der Test rot. Mit einem leeren Filter (countDocuments({})) wären auch gebuchte und wartende Belege dabei.
 */
describe.skipIf(!testDatabaseUrl)("Übersicht: offene Belege (#3401, Postgres)", () => {
  let sql: postgres.Sql;
  let uebersicht: typeof import("./vat.ts");
  let belege: typeof import("../modules/belege/index.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    await leeren(sql)`truncate document_cancellations, document_splits, document_amounts, documents, recurring_documents, company cascade`;
    await sql`insert into documents (sha256, filename, mime_type, size, status, supplier_name, invoice_number, document_date, gross, uploaded_at)
      values ('offen-1', 'offen-1.pdf', 'application/pdf', 1000, 'neu', 'Lieferant Eins', 'RE-1', date '2026-01-01', 1000, timestamptz '2026-11-01 12:00'),
        ('offen-2', 'offen-2.pdf', 'application/pdf', 1000, 'neu', 'Lieferant Zwei', 'RE-2', date '2026-01-02', 2000, timestamptz '2026-11-01 12:01'),
        ('gebucht', 'gebucht.pdf', 'application/pdf', 1000, 'gebucht', 'Lieferant Drei', 'RE-3', date '2026-01-03', 3000, timestamptz '2026-11-01 12:02'),
        ('wartend', 'wartend.pdf', 'application/pdf', 1000, 'wartend', 'Lieferant Vier', 'RE-4', date '2026-01-04', 4000, timestamptz '2026-11-01 12:03')`;
    // Vorlagegrundlagen mit Status „neu“: abgelegt und in Vorlage übernommen (#3298)
    const hinweis = { rechnungsnummer: "", vertragsnummer: [], kuenftigeForderung: false, abschlagszahlung: false, keinBeleg: true };
    await sql`insert into documents (sha256, filename, mime_type, size, status, supplier_name, invoice_number, document_date, gross, uploaded_at, abgelegt_am, abgelegt_grund)
      values ('abgelegt', 'abgelegt.pdf', 'application/pdf', 1000, 'neu', 'Lieferant Fünf', 'RE-5', date '2026-01-05', 5000, timestamptz '2026-11-01 12:04', now(), 'kein_buchungsbeleg')`;
    await sql`insert into recurring_documents (name, supplier_name, amounts, recurrence, anchor_day, start_date, next_date, sha256, filename, mime_type, size)
      values ('Vertrag', 'Lieferant Sechs', '[]'::jsonb, 'P1M', 1, date '2026-01-01', date '2026-02-01', 'vorlage-sha', 'vertrag.pdf', 'application/pdf', 1000)`;
    await sql`insert into documents (sha256, filename, mime_type, size, status, supplier_name, invoice_number, document_date, gross, uploaded_at, extracted_by, extraction_status, extraction)
      values ('vorlage-sha', 'vertrag.pdf', 'application/pdf', 1000, 'neu', 'Lieferant Sechs', 'RE-6', date '2026-01-06', 6000, timestamptz '2026-11-01 12:05', 'ki', 'fertig', ${JSON.stringify(hinweis)}::jsonb)`;
    uebersicht = await import("./vat.ts");
    belege = await import("../modules/belege/index.ts");
  });

  afterAll(async () => {
    await sql?.end();
  });

  it("zählt für die Übersicht dieselben offenen Belege wie countDocuments und die Liste unter „Zu prüfen“", async () => {
    const overview = await uebersicht.getOverview();
    const gezählt = await belege.countDocuments({ status: "neu" });
    const { anzahl } = await belege.belegliste({ status: "pruefen" }, "SKR03");
    expect(overview.belegeOffen).toBe(2);
    expect(overview.belegeOffen).toBe(gezählt);
    expect(overview.belegeOffen).toBe(anzahl.offen);
  });
});
