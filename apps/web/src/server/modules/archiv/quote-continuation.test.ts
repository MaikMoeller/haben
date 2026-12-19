import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Importiertes Angebot weiterbearbeiten", () => {
  const actor = "bearbeiter";
  const date = "2026-12-14";
  const pdf = new TextEncoder().encode("%PDF-1.4\n1 0 obj <</Type/Catalog>> endobj\n%%EOF");
  const hash = createHash("sha256").update(pdf).digest("hex");
  let sql: postgres.Sql;
  let database: typeof import("../../db/index.ts");
  let archive: typeof import("./index.ts");
  let importer: typeof import("../datenimport/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    database = await import("../../db/index.ts");
    archive = await import("./index.ts");
    importer = await import("../datenimport/index.ts");
    invoices = await import("../rechnungen/index.ts");
    const { createContact } = await import("../stammdaten/index.ts");
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', true)`;
    contactId = (
      await createContact(actor, {
        kundennummer: "",
        name: "Testkunde",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  }, 30_000);

  afterAll(async () => {
    await database?.closeDatabase();
    await sql?.end();
  });

  async function importQuote(
    externalId: string,
    relatedObjects: Record<string, unknown>[] = [],
    contact: string | null = contactId,
    withLines = true,
    status: "open" | "accepted" = "open",
    optionTaxRate?: number,
  ) {
    const result = await importer.runExternalImport(
      "import",
      {
        version: 2,
        source: "anderes-programm",
        kontenrahmen: "SKR03",
        entries: [
          {
            kind: "quote",
            externalId,
            number: "0042",
            date: "2026-11-01",
            status,
            contactId: contact,
            contactName: "Testkunde",
            currency: "EUR",
            net: 100_000,
            tax: 0,
            gross: 100_000,
            pdfSha256: hash,
            positions: withLines
              ? [
                  { description: "Hauptleistung", detail: "Details", quantity: 1000, unit: "Stk.", unitPrice: 100_000, kind: null },
                  {
                    description: "Option",
                    quantity: 1000,
                    unit: "Stk.",
                    unitPrice: 20_000,
                    kind: "optional",
                    ...(optionTaxRate === undefined ? {} : { taxRate: optionTaxRate }),
                  },
                ]
              : [],
            relatedObjects,
          },
        ],
      },
      async () => pdf,
    );
    return result.items[0]!.id;
  }

  it.each(["open", "accepted"] as const)("bestätigt ein Angebot mit Quellstatus %s einmalig und erzeugt einen Rechnungsentwurf", async (status) => {
    const id = await importQuote(`bestellen-${status}`, [], contactId, true, status);
    expect(await archive.archivQuoteWork(id)).toMatchObject({ canConfirm: true, canDecide: status === "open" });
    const results = await Promise.all([
      archive.confirmArchivQuote(actor, id.toUpperCase(), date, [2], contactId),
      archive.confirmArchivQuote(actor, id, date, [2], contactId),
    ]);
    expect(results[0].id).toBe(results[1].id);
    const [order] = await sql`select document, quote_id from order_confirmations where id=${results[0].id}`;
    expect(order?.document).toMatchObject({ quoteReference: { number: "0042", issueDate: "2026-11-01" }, totals: { gross: 120_000 } });
    expect(order?.quote_id).toBeNull();
    expect(await archive.archivQuoteWork(id)).toMatchObject({ decision: status === "open" ? "accepted" : null, canDecide: false, confirmation: results[0] });
    expect(await archive.listImportedQuotes()).toContainEqual(expect.objectContaining({ id, status: "accepted", number: "0042" }));
    expect(await sql`select status from legacy_order_documents where id=${id}`).toEqual([{ status }]);
    expect(await sql`select decision from legacy_quote_decisions where id=${id}`).toEqual(status === "open" ? [{ decision: "accepted" }] : []);
    expect(await sql`select distinct actor from audit_log where table_name='legacy_quote_decisions'`).toContainEqual({ actor });
    expect(await sql`select count(*)::int as n from quotes`).toEqual([{ n: 0 }]);
    const invoice = await invoices.confirmationToInvoice(actor, results[0].id, date);
    expect(invoice).toMatchObject({ orderConfirmationId: results[0].id, status: "draft", number: null, gross: 120_000 });
    await expect(invoices.confirmationToInvoice(actor, results[0].id, date)).rejects.toThrow("schon berechnet");
    expect(await sql`select sha256 from legacy_order_files where order_id=${id}`).toEqual([{ sha256: hash }]);
    const { loadFile } = await import("../../storage.ts");
    expect(await loadFile(hash)).toEqual(Buffer.from(pdf));
  });

  it("erfasst eine Ablehnung separat, sperrt eine Bestätigung und erstellt höchstens einen Entwurf", async () => {
    const id = await importQuote("ablehnen");
    await archive.decideArchivQuote(actor, id, "declined");
    await archive.decideArchivQuote(actor, id, "declined");
    await expect(archive.decideArchivQuote(actor, id, "accepted")).rejects.toThrow("bereits erfasst");
    await expect(archive.confirmArchivQuote(actor, id, date, [], contactId)).rejects.toThrow("keine neue Auftragsbestätigung");
    const ids = await Promise.all([archive.copyArchivQuote(actor, id, date), archive.copyArchivQuote(actor, id.toUpperCase(), date)]);
    expect(ids[0]).toBe(ids[1]);
    expect(await sql`select number, status from quotes where id=${ids[0]!}`).toEqual([{ number: null, status: "draft" }]);
    expect(await sql`select status from legacy_order_documents where id=${id}`).toEqual([{ status: "open" }]);
  });

  it("fordert einen Kunden und sperrt vorhandene Rechnungsbezüge auch bei gleicher Angebotsnummer", async () => {
    const id = await importQuote("ohne-kunde", [], null);
    await expect(archive.confirmArchivQuote(actor, id, date, [1], null)).rejects.toThrow("Auswahl");
    await expect(archive.confirmArchivQuote(actor, id, date, [], null)).rejects.toThrow("Wähle einen Kunden");
    const billed = await importQuote("bereits-berechnet", [{ kind: "invoice", externalId: "anders" }], contactId, true, "accepted");
    expect(await archive.archivQuoteWork(billed)).toMatchObject({ invoice: true, canConfirm: false });
    await expect(archive.confirmArchivQuote(actor, billed, date, [], contactId)).rejects.toThrow("keine neue Auftragsbestätigung");
    const native = await invoices.createQuoteDraft(
      actor,
      { ...(await invoices.newQuoteDefaults(date)), lines: [] },
      {
        externalSource: "anderes-programm",
        externalId: "bereits-berechnet",
      },
    );
    expect(await archive.copyArchivQuote(actor, billed, date)).toBe(native.id);
    const listed = await archive.listImportedQuotes();
    expect(listed).not.toContainEqual(expect.objectContaining({ id: billed }));
    expect(listed).toContainEqual(expect.objectContaining({ id, number: "0042" }));
    expect(await archive.confirmArchivQuote(actor, id, date, [], contactId)).toHaveProperty("number");
  });

  it("legt bei nicht übernehmbaren Positionen einen leeren Entwurf an und sperrt die Auftragsbestätigung", async () => {
    const id = await importQuote("ohne-positionen", [], contactId, false);
    expect(await archive.archivQuoteWork(id)).toMatchObject({ linesUsable: false, canConfirm: false });
    await expect(archive.confirmArchivQuote(actor, id, date, [], contactId)).rejects.toThrow("nicht eindeutig");
    const draftId = await archive.copyArchivQuote(actor, id, date);
    expect((await invoices.getQuote(draftId))?.lines).toEqual([]);
  });

  it("überschreibt den expliziten Steuersatz einer optionalen Position nicht", async () => {
    const id = await importQuote("option-mit-steuer", [], contactId, true, "open", 1900);
    expect(await archive.archivQuoteWork(id)).toMatchObject({ linesUsable: false, canConfirm: false });
    await expect(archive.confirmArchivQuote(actor, id, date, [2], contactId)).rejects.toThrow("nicht eindeutig");
  });

  it("lässt nur eine Weiterbearbeitung zu und zeigt einen übernommenen Entwurf einmal in der Liste", async () => {
    const id = await importQuote("entwurf-statt-bestaetigung", [], contactId, true, "accepted");
    const draftId = await archive.copyArchivQuote(actor, id, date);
    expect(await archive.listImportedQuotes()).not.toContainEqual(expect.objectContaining({ id }));
    expect(await archive.archivQuoteWork(id)).toMatchObject({ draftId, canConfirm: false });
    await expect(archive.confirmArchivQuote(actor, id, date, [], contactId)).rejects.toThrow("keine neue Auftragsbestätigung");

    const other = await importQuote("bestaetigung-statt-entwurf", [], contactId, true, "accepted");
    const attempts = await Promise.allSettled([archive.confirmArchivQuote(actor, other, date, [], contactId), archive.copyArchivQuote(actor, other, date)]);
    expect(attempts.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  });
});
