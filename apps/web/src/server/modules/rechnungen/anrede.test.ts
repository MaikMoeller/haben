import { execFileSync } from "node:child_process";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Platzhalter {anrede} (#3129): die Anrede der am Beleg gewählten Person in Vorschau, Entwurfs-PDF und beim
 * Festschreiben, ohne Person oder ohne Anrede „Guten Tag“. Der festgeschriebene Beleg und seine Siegel bleiben, wenn sich
 * die Anrede später ändert. Mit echtem PDF, damit das Entwurfs-PDF lesbar ist. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Platzhalter {anrede} (Postgres, #3129)", () => {
  let invoices: typeof import("./index.ts");
  let preview: typeof import("./document-preview.ts");
  let persons: typeof import("../stammdaten/contact-persons.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let integrity: typeof import("../auswertungen/integrity.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb({ echtePdf: true });
    invoices = await import("./index.ts");
    preview = await import("./document-preview.ts");
    persons = await import("../stammdaten/contact-persons.ts");
    contacts = await import("../stammdaten/contacts.ts");
    integrity = await import("../auswertungen/integrity.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate invoice_lines, invoices, invoice_number_counters, contact_persons, contact_versions, contacts, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "buchhaltung@nordwerk.example",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
  });

  const maraInput = { name: "Mara Beispiel", email: "mara@nordwerk.example", telefon: "+49 40 7654321", funktion: "Einkauf" };

  const draftInput = (overrides: Record<string, unknown> = {}) => ({
    contactId,
    issueDate: "2026-09-05",
    serviceFrom: null,
    serviceTo: null,
    paymentTermDays: 14,
    format: "zugferd" as const,
    note: "",
    lines: [{ description: "Leistungen August", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }],
    ...overrides,
  });

  /** Eingabe der Vorschau aus dem Formular wie im Editor */
  const vorschauEingabe = {
    kind: "rechnung",
    number: "",
    issueDate: "2026-09-05",
    dueDate: "2026-09-19",
    validUntil: "",
    serviceFrom: null,
    serviceTo: null,
    paymentTermDays: 14,
    buyerOrderReference: "",
    sellerOrderReference: "",
    despatchAdviceReference: "",
    lines: [{ description: "Leistungen August", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    discount: null,
    plan: [],
    note: "",
    taxTreatment: "regulaer",
    exemptionReason: "",
    priceMode: "netto",
    language: "de",
    variant: null,
    corrects: null,
    currency: "EUR",
    skonto: [],
    sepaMandateId: null,
    design: {},
  };

  it("Vorschau, Entwurfs-PDF und Festschreiben setzen die Anrede der gewählten Person ein, sonst „Guten Tag“ (#3129)", async () => {
    const anrede = "Sehr geehrte Frau Beispiel";
    const mara = await persons.createContactPerson(actor, contactId, { ...maraInput, anrede });
    const ohne = await persons.createContactPerson(actor, contactId, { ...maraInput, name: "Jonas Probe" });
    const intro = "{anrede}, wie besprochen:";
    const pdfText = (pdf: Uint8Array) => execFileSync("pdftotext", ["-", "-"], { input: pdf, encoding: "utf8" }).replace(/\s+/g, " ");
    const vorschau = async (contactPersonId: string | null) =>
      (await preview.documentPreview(preview.documentPreviewSchema.parse({ ...vorschauEingabe, contactId, intro, contactPersonId }))).text
        .flatMap((part) => part.lines)
        .join(" ")
        .replace(/\s+/g, " ");

    expect(await vorschau(mara)).toContain(`${anrede}, wie besprochen:`);
    expect(await vorschau(ohne)).toContain("Guten Tag, wie besprochen:");
    expect(await vorschau(null)).toContain("Guten Tag, wie besprochen:");

    const draft = await invoices.createDraft(actor, draftInput({ contactPersonId: mara, intro }));
    expect(pdfText((await invoices.invoiceDraftPdf(draft.id))!.pdf)).toContain(`${anrede}, wie besprochen:`);
    const ohnePerson = await invoices.createDraft(actor, draftInput({ intro }));
    expect(pdfText((await invoices.invoiceDraftPdf(ohnePerson.id))!.pdf)).toContain("Guten Tag, wie besprochen:");

    const invoice = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    expect(invoice.intro).toBe(`${anrede}, wie besprochen:`);
    expect(invoice.buyer?.ansprechpartner).toEqual({ ...maraInput, anrede });
    // Der festgeschriebene Beleg behält den Text, auch wenn sich die Anrede an der Person ändert
    const siegelVorher = await sql`select * from seals order by id`;
    await persons.updateContactPerson(actor, mara, { ...maraInput, anrede: "Liebe Mara" });
    expect((await invoices.getInvoice(draft.id))?.invoice.intro).toBe(`${anrede}, wie besprochen:`);
    expect(await sql`select * from seals order by id`).toEqual(siegelVorher);
    expect((await integrity.checkIntegrity("2026-09-10")).problems).toEqual([]);
  }, 60_000);
});
