import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { pdfText } from "./test-pdf-text.ts";

/** #245: Auftragsbestätigung und Lieferschein zum Angebot eines Markenprofils im PDF in dessen Gestaltung */
describe.skipIf(!testDatabaseUrl)("Markenprofil in Auftragsbestätigung und Lieferschein (Postgres, echte PDFs)", () => {
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-05";

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("Auftragsbestätigung und Lieferschein zum Angebot eines Profils tragen dessen Fußzeile (#245)", async () => {
    const rechnungen = await import("./index.ts");
    const confirmations = await import("./order-confirmations.ts");
    const notes = await import("./delivery-notes.ts");
    const { createContact } = await import("../stammdaten/contacts.ts");
    const { markenprofilAnlegen, saveDesign } = await import("../stammdaten/index.ts");
    const { loadFile } = await import("../../storage.ts");
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const contactId = (
      await createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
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
    const studio = await markenprofilAnlegen(actor, { name: "Studio", brand: "", email: "", phone: "", website: "", bankverbindungId: null });
    await saveDesign(actor, { footerColumns: ["{firma}\nStudiofuss Nordlicht", "{iban}", "{steuernummer}"] }, studio);
    const draft = await rechnungen.createQuoteDraft(actor, {
      contactId,
      letterheadProfileId: studio,
      issueDate: "2026-10-01",
      validUntil: "2026-10-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [{ description: "Steuergerät SG-200", quantity: 10_000, unit: "Stk.", unitPrice: 25_000, taxRate: 1900 }],
    } as never);
    const quote = await rechnungen.finalizeQuote(actor, draft.id);
    await rechnungen.setQuoteDecision(actor, quote.id, "angenommen");
    await sql`update quotes set decided_at = '2026-10-01T10:00:00+02:00' where id = ${quote.id}`;
    const { confirmation } = await confirmations.createOrderConfirmation(actor, { quoteId: quote.id }, "2026-10-02", { id: crypto.randomUUID() });
    const [ab] = await sql`select pdf_sha256 from order_confirmations where id = ${confirmation.id}`;
    expect(pdfText(await loadFile(ab!.pdf_sha256))).toContain("Studiofuss Nordlicht");

    const note = await notes.createDeliveryNoteDraft(actor, confirmation.id, heute, { lines: [{ position: 1, quantity: 6_000 }] });
    await notes.finalizeDeliveryNote(actor, note.id);
    const [ls] = await sql`select pdf_sha256 from delivery_notes where id = ${note.id}`;
    expect(pdfText(await loadFile(ls!.pdf_sha256))).toContain("Studiofuss Nordlicht");
  }, 60_000);
});
