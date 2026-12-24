import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { draftLineSchema } from "./draft-line.ts";
import { lieferscheinZumAngebot, lieferscheinZurRechnung } from "./test-lieferschein.ts";

it("nimmt höchstens 2000 Zeichen, wie die Beschreibung (#1210)", () => {
  const position = { description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 8000, taxRate: 1900 };
  expect(draftLineSchema.parse({ ...position, textAfter: "x".repeat(2000) }).textAfter).toHaveLength(2000);
  expect(draftLineSchema.safeParse({ ...position, textAfter: "x".repeat(2001) }).error?.issues[0]?.message).toBe("Textzeile höchstens 2000 Zeichen");
});

// Textzeile nach einer Position (#1210): auf allen Wegen gespeichert, Summen und Buchung bleiben, wie sie ohne sie wären
describe.skipIf(!testDatabaseUrl)("Textzeile zwischen den Positionen (Postgres, #1210)", () => {
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let recurring: typeof import("./recurring.ts");
  let sql: postgres.Sql;
  let contactId: string;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    recurring = await import("./recurring.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    // Siegel und Audit-Log mit, sonst meldet die Integritätsprüfung die geleerten Belege der vorigen Tests
    await leeren(
      sql,
    )`truncate seals, audit_log, audit_chain, recurring_invoices, delivery_note_drafts, delivery_notes, order_confirmations, quote_lines, quotes, quote_number_counters,
      journal_lines, journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 14)`;
    const contacts = await import("../stammdaten/contacts.ts");
    const contact = await contacts.createContact(actor, {
      kundennummer: "10001",
      name: "Beispiel GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "kunde@example.com",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    contactId = contact.id;
  });

  const position = (description: string, mehr: object = {}) => ({
    description,
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice: 10_000,
    taxRate: 1900 as const,
    ...mehr,
  });
  const TEXT = "Prüfung im *Keller* erst nach Räumung";
  const zeilen = [position("Wartung", { textAfter: TEXT }), position("Anfahrt")];
  const gespeichert = [
    { description: "Wartung", text_after: TEXT },
    { description: "Anfahrt", text_after: "" },
  ];
  const texte = async (table: "invoice_lines" | "quote_lines", column: "invoice_id" | "quote_id", id: string) =>
    (await sql`select description, text_after from ${sql(table)} where ${sql(column)} = ${id} order by position`).map((row) => ({ ...row }));

  /** Textzeilen je festgeschriebenem Lieferschein */
  const lieferscheine = async () =>
    (await sql`select document from delivery_notes order by number`).map((row) =>
      row.document.lines.map((line: { textAfter?: string }) => line.textAfter ?? ""),
    );

  const rechnungsentwurf = (lines: object[]) =>
    invoices.createDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: lines as never,
    });
  const angebot = async (lines: object[]) => {
    const entwurf = await invoices.createQuoteDraft(actor, {
      contactId,
      issueDate: "2026-11-02",
      validUntil: "2026-11-30",
      serviceFrom: null,
      serviceTo: null,
      intro: "",
      note: "",
      lines: lines as never,
    });
    return quotes.finalizeQuote(actor, entwurf.id);
  };
  const vorlage = (lines: object[]) =>
    recurring.createRecurring(actor, {
      name: "Wartung Beispiel GmbH",
      active: true,
      contactId,
      format: "zugferd",
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer",
      exemptionReason: "",
      lines: lines as never,
      recurrence: "P1Y" as const,
      nextDate: "2026-11-02",
      endDate: null,
      servicePeriod: "laufend",
      mode: "entwurf",
    });

  it("steht in der festgeschriebenen Rechnung und im XML, versiegelt; Storno, Korrektur, Kopie und Lieferschein behalten sie", async () => {
    const rechnung = await invoices.finalizeInvoice(actor, (await rechnungsentwurf(zeilen)).id, kleinunternehmerStand);
    expect(await texte("invoice_lines", "invoice_id", rechnung.id)).toEqual(gespeichert);
    expect(rechnung.xml).toContain("Nach Pos. 1: Prüfung im Keller erst nach Räumung");

    await lieferscheinZurRechnung(rechnung.id);
    expect(await lieferscheine()).toEqual([[TEXT, ""]]);

    const kopie = await invoices.copyInvoice(actor, rechnung.id, "2026-12-01");
    expect(await texte("invoice_lines", "invoice_id", kopie.id)).toEqual(gespeichert);
    const korrektur = await invoices.createCorrection(actor, rechnung.id, "2026-11-03");
    expect(await texte("invoice_lines", "invoice_id", korrektur.id)).toEqual(gespeichert);
    await invoices.deleteDraft(actor, korrektur.id);
    const storno = await invoices.cancelInvoice(actor, rechnung.id, "2026-11-03");
    expect(await texte("invoice_lines", "invoice_id", storno.id)).toEqual(gespeichert);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  }, 60_000);

  it("ändert Summen und Buchung nicht", async () => {
    const stand = async (lines: object[]) => {
      const { id } = await invoices.finalizeInvoice(actor, (await rechnungsentwurf(lines)).id, kleinunternehmerStand);
      const summen = await sql`select net, tax, gross from invoices where id = ${id}`;
      const buchung = await sql`select l.account, l.debit, l.credit, l.tax_code from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_type = 'invoice' and e.source_id = ${id} order by l.account, l.debit, l.credit`;
      return { summen: summen.map((row) => ({ ...row })), buchung: buchung.map((row) => ({ ...row })) };
    };
    const mit = await stand(zeilen);
    expect(mit.buchung.length).toBeGreaterThan(0);
    expect(mit).toEqual(await stand([position("Wartung"), position("Anfahrt")]));
  }, 60_000);

  it("geht vom Angebot in Kopie, Auftragsbestätigung, Lieferschein und Rechnung", async () => {
    const fertig = await angebot(zeilen);
    expect(await texte("quote_lines", "quote_id", fertig.id)).toEqual(gespeichert);
    const kopie = await quotes.copyQuote(actor, fertig.id, "2026-12-01");
    expect(await texte("quote_lines", "quote_id", kopie.id)).toEqual(gespeichert);

    await invoices.setQuoteDecision(actor, fertig.id, "angenommen");
    // Erst die Auftragsbestätigung, dann der Lieferschein über alle offenen Mengen
    await lieferscheinZumAngebot(fertig.id);
    expect(await lieferscheine()).toEqual([[TEXT, ""]]);
    const [bestaetigung] = await sql`select id, to_char(issue_date, 'YYYY-MM-DD') as tag from order_confirmations`;
    const ausBestaetigung = await invoices.confirmationToInvoice(actor, bestaetigung!.id, bestaetigung!.tag);
    expect(await texte("invoice_lines", "invoice_id", ausBestaetigung.id)).toEqual(gespeichert);
    expect(await sql`select * from haben_integrity_problems(100)`).toEqual([]);
  }, 60_000);

  it("fällt mit ihrer Position weg, wenn der Kunde sie im Angebot nicht wählt", async () => {
    const fertig = await angebot([
      position("Wartung", { textAfter: "zur Wartung" }),
      position("Wartung mit Batterien", { kind: "alternative", textAfter: "zu den Batterien" }),
      position("Rauchmelder", { kind: "optional", textAfter: "zum Rauchmelder" }),
      position("Anfahrt"),
    ]);
    await invoices.setQuoteDecision(actor, fertig.id, "angenommen", [2]);
    const rechnung = await quotes.quoteToInvoice(actor, fertig.id, "2026-12-01");
    expect(await texte("invoice_lines", "invoice_id", rechnung.id)).toEqual([
      { description: "Wartung mit Batterien", text_after: "zu den Batterien" },
      { description: "Anfahrt", text_after: "" },
    ]);
  }, 60_000);

  it("geht aus der wiederkehrenden Rechnung in jede Rechnung, mit eingesetzten Platzhaltern", async () => {
    await vorlage([position("Wartung", { textAfter: "Turnus {jahr}" }), position("Anfahrt")]);
    expect((await recurring.runDueRecurring("2026-11-02", kleinunternehmerStand)).created).toBe(1);
    const [erzeugt] = await sql`select id from invoices`;
    expect(await texte("invoice_lines", "invoice_id", erzeugt!.id)).toEqual([
      { description: "Wartung", text_after: "Turnus 2026" },
      { description: "Anfahrt", text_after: "" },
    ]);
  }, 60_000);
});
