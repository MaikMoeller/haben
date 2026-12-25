import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("Monat im Nummernformat und durchlaufender Zähler (Postgres, #328)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let lastFinalizedByCircle: typeof import("./number-counter.ts").lastFinalizedByCircle;
  let quotes: typeof import("./quotes.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let formats: typeof import("./number-formats.ts");
  let foreign: typeof import("./fremdrechnung.ts");
  const actor = "test-user";
  let contactId: string;

  const invoiceDraft = (issueDate = "2026-03-02") =>
    invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    });
  const quoteDraft = (issueDate = "2026-03-02") =>
    invoices.createQuoteDraft(actor, {
      contactId,
      issueDate,
      validUntil: issueDate,
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 10_000, taxRate: 1900 }],
    });
  const finalizeNew = async (issueDate?: string) => (await invoices.finalizeInvoice(actor, (await invoiceDraft(issueDate)).id, kleinunternehmerStand)).number;
  const finalizeQuote = async (issueDate?: string) => (await quotes.finalizeQuote(actor, (await quoteDraft(issueDate)).id)).number;
  const QUOTE = "AN-{JJJJ}-{NNN}";

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    ({ lastFinalizedByCircle } = await import("./number-counter.ts"));
    quotes = await import("./quotes.ts");
    contacts = await import("../stammdaten/contacts.ts");
    formats = await import("./number-formats.ts");
    foreign = await import("./fremdrechnung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = (
      await contacts.createContact(actor, {
        kundennummer: "10001",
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

  it("nimmt Jahr und Monat aus dem Rechnungsdatum; der jährliche Zähler beginnt im Januar neu", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{MM}-{NNNN}", quote: QUOTE });
    expect(await finalizeNew("2026-10-31")).toBe("RE-2026-10-0001");
    expect(await finalizeNew("2026-11-01")).toBe("RE-2026-11-0002");
    expect(await finalizeNew("2026-12-31")).toBe("RE-2026-12-0003");
    expect(await finalizeNew("2027-01-02")).toBe("RE-2027-01-0001");
  });

  it("beginnt mit {MM} und Jahr jeden Monat neu und nimmt den Zählerstand beim Einschalten mit", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE });
    await invoices.setNextNumber(actor, "2026-11-07", 42);
    expect(await finalizeNew("2026-11-30")).toBe("RE-2611-0042");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true });
    expect(await finalizeNew("2026-11-29")).toBe("RE-2611-0043");
    expect(await finalizeNew("2026-12-01")).toBe("RE-2612-0001");
    expect(await finalizeNew("2027-01-02")).toBe("RE-2701-0001");
    expect(await invoices.numbering("2026-12-01")).toMatchObject({ monthly: true, running: false, last: 1, next: "RE-2612-0002" });
  });

  it("übernimmt beim Einschalten den Monat aus der Fremdnummer statt aus dem Rechnungsdatum", async () => {
    const format = "RE-{JJ}{MM}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE });
    await foreign.adoptForeignInvoice(
      actor,
      {
        number: "RE-2610-0050",
        issueDate: "2026-11-02",
        dueDate: "2026-11-16",
        contactId,
        taxes: [{ rate: 1900, net: 100_000, tax: 19_000 }],
      },
      new TextEncoder().encode("%PDF-1.7\n"),
      kleinunternehmerStand,
    );
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoiceMonthly: true });

    expect(await finalizeNew("2026-10-03")).toBe("RE-2610-0051");
  });

  it("startet den Angebotszähler monatlich hinter vorhandenen Nummern und nimmt ihn beim Jahreswechsel mit", async () => {
    const format = "AN-{JJ}{MM}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format });
    expect(await finalizeQuote("2026-11-01")).toBe("AN-2611-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: true });
    expect(await finalizeQuote("2026-11-02")).toBe("AN-2611-0002");
    expect(await finalizeQuote("2026-12-01")).toBe("AN-2612-0001");
    expect(await finalizeQuote("2027-01-02")).toBe("AN-2701-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: false });
    expect(await finalizeQuote("2026-11-03")).toBe("AN-2611-0003");
  });

  it("übernimmt Angebotsnummern je Kunde im vorhandenen Monatskreis", async () => {
    const format = "AN-{JJ}{MM}-{KUNDENNR}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: true });
    expect(await finalizeQuote("2026-11-01")).toBe("AN-2611-10001-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: true, quotePerCustomer: true });
    expect(await finalizeQuote("2026-11-02")).toBe("AN-2611-10001-0002");
    expect(await finalizeQuote("2026-12-01")).toBe("AN-2612-10001-0001");
  });

  it("gibt dem Angebotseditor den monatlichen Nummernkreis", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJ}{MM}-{NNNN}", quoteMonthly: true });
    const { editorContext } = await import("../stammdaten/editor-context.ts");
    expect((await editorContext("angebot", "draft")).numberMonthly).toBe(true);
  });

  it("beginnt im Monatsformat bei 1, wenn frühere Rechnungen in diesem Monat ein anderes Format haben", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: QUOTE });
    for (let i = 0; i < 4; i++) await finalizeNew("2026-11-01");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{MM}-{NNN}", quote: QUOTE, invoiceMonthly: true });

    expect(await invoices.numbering("2026-11-02")).toMatchObject({ last: 0, next: "RE-2026-11-001" });
    await invoices.setNextNumber(actor, "2026-11-02", 1);
    expect(await finalizeNew("2026-11-02")).toBe("RE-2026-11-001");
  });

  it("verlangt für den monatlichen Neustart {MM} und das Jahr und lehnt den durchlaufenden Modus gleichzeitig ab", async () => {
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceMonthly: true })).rejects.toThrow(/\{MM\}/);
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true })).rejects.toThrow(/Jahr/);
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true });
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true, invoiceRunning: true })).rejects.toThrow(
      /zugleich/,
    );
  });

  it("verlangt auch bei Angeboten, Auftragsbestätigungen und Lieferscheinen {MM} und ein Jahr", async () => {
    const base = { invoice: "RE-{JJJJ}-{NNN}", quote: "AN-{JJ}{MM}-{NNNN}" };
    await expect(formats.saveNumberFormats(actor, { ...base, quote: "AN-{JJJJ}-{NNNN}", quoteMonthly: true })).rejects.toThrow(/Angebote: .*\{MM\}/);
    await expect(formats.saveNumberFormats(actor, { ...base, orderConfirmation: "AB-{JJJJ}-{NNNN}", orderConfirmationMonthly: true })).rejects.toThrow(
      /Auftragsbestätigungen: .*\{MM\}/,
    );
    await expect(formats.saveNumberFormats(actor, { ...base, deliveryNote: "LS-{JJJJ}-{NNNN}", deliveryNoteMonthly: true })).rejects.toThrow(
      /Lieferscheine: .*\{MM\}/,
    );
  });

  it("vergibt bei gleichzeitiger Festschreibung im selben Monat zwei eindeutige Nummern", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true });
    const numbers = await Promise.all([finalizeNew("2026-11-01"), finalizeNew("2026-11-02")]);
    expect(numbers.sort()).toEqual(["RE-2611-0001", "RE-2611-0002"]);
  });

  it("führt monatliche Kreise auch je Kunde getrennt", async () => {
    await formats.saveNumberFormats(actor, {
      invoice: "RE-{JJ}{MM}-{KUNDENNR}-{NNNN}",
      quote: QUOTE,
      invoiceMonthly: true,
      invoicePerCustomer: true,
    });
    expect(await finalizeNew("2026-11-01")).toBe("RE-2611-10001-0001");
    expect(await finalizeNew("2026-12-01")).toBe("RE-2612-10001-0001");
  });

  it("übernimmt beim gemeinsamen Einschalten von Monats- und Kundenzähler passende Nummern je Kunde", async () => {
    const format = "RE-{JJ}{MM}-{KUNDENNR}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE });
    expect(await finalizeNew("2026-11-01")).toBe("RE-2611-10001-0001");
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoiceMonthly: true, invoicePerCustomer: true });
    expect(await finalizeNew("2026-11-02")).toBe("RE-2611-10001-0002");
    expect(await finalizeNew("2026-12-01")).toBe("RE-2612-10001-0001");
  });

  it.each([false, true])("übernimmt monatliche Rechnungen beim späteren Wechsel auf den Kundenzähler (läuft weiter: %s)", async (running) => {
    const format = "RE-{JJ}{MM}-{KUNDENNR}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoiceMonthly: true });
    expect(await finalizeNew("2026-10-01")).toBe("RE-2610-10001-0001");
    expect(await finalizeNew("2026-10-02")).toBe("RE-2610-10001-0002");
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoiceMonthly: false, invoiceRunning: running });
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoicePerCustomer: true });

    expect(await finalizeNew("2026-10-07")).toBe("RE-2610-10001-0003");
  });

  it.each([false, true])("übernimmt monatliche Angebote beim späteren Wechsel auf den Kundenzähler (läuft weiter: %s)", async (running) => {
    const format = "AN-{JJ}{MM}-{KUNDENNR}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: true });
    expect(await finalizeQuote("2026-10-01")).toBe("AN-2610-10001-0001");
    expect(await finalizeQuote("2026-10-02")).toBe("AN-2610-10001-0002");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quoteMonthly: false, quoteRunning: running });
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNN}", quote: format, quotePerCustomer: true });

    expect(await finalizeQuote("2026-10-07")).toBe("AN-2610-10001-0003");
  });

  it("übernimmt beim Wechsel zurück auf jährlich den höchsten Monatszähler des Jahres", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true });
    expect(await finalizeNew("2026-11-01")).toBe("RE-2611-0001");
    expect(await finalizeNew("2026-12-01")).toBe("RE-2612-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: false });
    expect(await finalizeNew("2026-12-15")).toBe("RE-2612-0002");
  });

  it("lässt den Zähler auf Wunsch über den Jahreswechsel weiterlaufen, ab der letzten Nummer des Kreises", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{MM}-{NNNN}", quote: QUOTE });
    expect(await finalizeNew("2026-11-30")).toBe("RE-2026-11-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{MM}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    expect(await finalizeNew("2026-12-31")).toBe("RE-2026-12-0002");
    expect(await finalizeNew("2027-01-02")).toBe("RE-2027-01-0003");
    const rows = await sql`select number, number_year, number_counter from invoices where status = 'final' order by number_counter`;
    expect(rows.map((r) => [r.number_year, r.number_counter])).toEqual([
      [2026, 1],
      [0, 2],
      [0, 3],
    ]);
    // Angebote zählen getrennt und beginnen weiter jährlich neu
    expect(await finalizeQuote("2026-12-31")).toBe("AN-2026-001");
    expect(await finalizeQuote("2027-01-02")).toBe("AN-2027-001");
  });

  it("schaltet den Zähler je Kreis um, auch nur für Angebote", async () => {
    await formats.saveNumberFormats(actor, { invoice: "{JJJJ}-{NNN}", quote: "AN-{NNNN}", quoteRunning: true });
    expect(await finalizeQuote("2026-12-31")).toBe("AN-0001");
    expect(await finalizeQuote("2027-01-02")).toBe("AN-0002");
    expect(await finalizeNew("2027-01-02")).toBe("2027-001");
    const [company] = await sql`select invoice_counter_running, quote_counter_running from company`;
    expect(company).toEqual({ invoice_counter_running: false, quote_counter_running: true });
  });

  it("verlangt das Jahr nur, wenn der Zähler jährlich neu beginnt", async () => {
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{NNNN}", quote: QUOTE })).rejects.toThrow(/Rechnungen: .*Jahr/);
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{MM}-{NNNN}", quote: QUOTE })).rejects.toThrow(/Rechnungen: .*Jahr/);
    await formats.saveNumberFormats(actor, { invoice: "RE-{NNNN}", quote: QUOTE, invoiceRunning: true });
    // Ohne Angabe bleibt der Schalter, wie er ist
    await formats.saveNumberFormats(actor, { invoice: "RE-{NNNN}", quote: QUOTE });
    expect(await finalizeNew("2026-03-02")).toBe("RE-0001");
    // Zurück auf jährlich geht nur mit dem Jahr im Format
    await expect(formats.saveNumberFormats(actor, { invoice: "RE-{NNNN}", quote: QUOTE, invoiceRunning: false })).rejects.toThrow(/Jahr/);
  });

  it("setzt beim Umzug die nächste laufende Nummer je Kreis, auch für Angebote", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{NNNN}", quote: "AN-{NNNN}", invoiceRunning: true, quoteRunning: true });
    await invoices.setNextNumber(actor, "2026-11-07", 412);
    await invoices.setNextNumber(actor, "2026-11-07", 57, "angebot");
    expect(await invoices.numbering("2026-11-07")).toMatchObject({ running: true, last: 411, next: "RE-0412" });
    expect(await invoices.numbering("2026-11-07", "angebot")).toMatchObject({ running: true, last: 56, next: "AN-0057" });
    expect(await finalizeNew("2027-01-02")).toBe("RE-0412");
    expect(await finalizeQuote("2027-01-02")).toBe("AN-0057");
    await expect(invoices.setNextNumber(actor, "2026-11-07", 400)).rejects.toThrow(/größer als RE-0412/);
  });

  it("vergibt auch dem Storno die nächste Nummer des durchlaufenden Kreises", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    const original = await invoices.finalizeInvoice(actor, (await invoiceDraft("2026-12-30")).id, kleinunternehmerStand);
    const storno = await invoices.cancelInvoice(actor, original.id, "2027-01-04");
    expect([original.number, storno.number]).toEqual(["RE-2026-0001", "RE-2027-0002"]);
  });
  it("startet den durchlaufenden Kreis hinter der höchsten Nummer aller Monatskreise", async () => {
    const format = "RE-{JJ}{MM}-{NNNN}";
    await formats.saveNumberFormats(actor, { invoice: format, quote: QUOTE, invoiceMonthly: true });
    await invoices.setNextNumber(actor, "2026-10-01", 9);
    await invoices.setNextNumber(actor, "2026-11-01", 4);
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceMonthly: false, invoiceRunning: true });
    expect(await finalizeNew("2026-12-01")).toBe("RE-2026-0009");
  });

  it("übernimmt bei Auftragsbestätigungen und Lieferscheinen beim Wechsel aus Monatskreisen den höchsten Stand", async () => {
    const format = "AB-{JJ}{MM}-{NNNN}";
    await formats.saveNumberFormats(actor, {
      invoice: "RE-{JJJJ}-{NNN}",
      quote: QUOTE,
      orderConfirmation: format,
      orderConfirmationMonthly: true,
      deliveryNote: format,
      deliveryNoteMonthly: true,
    });
    for (const kind of ["auftragsbestaetigung", "lieferschein"] as const) {
      await invoices.setNextNumber(actor, "2026-10-01", 4, kind);
      await invoices.setNextNumber(actor, "2026-11-01", 2, kind);
    }
    await formats.saveNumberFormats(actor, {
      invoice: "RE-{JJJJ}-{NNN}",
      quote: QUOTE,
      orderConfirmation: "AB-{JJJJ}-{NNNN}",
      orderConfirmationMonthly: false,
      deliveryNote: "LS-{JJJJ}-{NNNN}",
      deliveryNoteMonthly: false,
      orderConfirmationRunning: true,
      deliveryNoteRunning: true,
    });
    expect(await invoices.numbering("2026-10-01", "auftragsbestaetigung")).toMatchObject({ running: true, last: 3, next: "AB-2026-0004" });
    expect(await invoices.numbering("2026-10-01", "lieferschein")).toMatchObject({ running: true, last: 3, next: "LS-2026-0004" });
  });

  it("nimmt beim jährlichen Wechsel in den durchlaufenden Kreis das jüngste Kalenderjahr", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE });
    await invoices.setNextNumber(actor, "2025-11-01", 100);
    await invoices.setNextNumber(actor, "2026-11-01", 4);
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    expect(await finalizeNew("2027-01-01")).toBe("RE-2027-0004");
  });

  it("zählt nach Monats- und Jahreswechsel im durchlaufenden Kreis ohne doppelte Nummer weiter", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJ}{MM}-{NNNN}", quote: QUOTE, invoiceMonthly: true });
    await invoices.setNextNumber(actor, "2026-12-01", 1);
    await finalizeNew("2026-12-01");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceMonthly: false });
    await finalizeNew("2027-01-01");
    await finalizeNew("2027-01-02");
    await finalizeNew("2027-01-03");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    expect(await finalizeNew("2027-01-04")).toBe("RE-2027-0004");
  });

  it("zählt beim erneuten Einschalten des durchlaufenden Zählers hinter der letzten Nummer des Jahres weiter", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    expect(await finalizeNew("2026-03-02")).toBe("RE-2026-0001");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: false });
    expect(await finalizeNew("2027-01-04")).toBe("RE-2027-0001");
    expect(await finalizeNew("2027-01-05")).toBe("RE-2027-0002");
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE, invoiceRunning: true });
    expect(await finalizeNew("2027-02-01")).toBe("RE-2027-0003");
  });

  it("liefert je Nummernkreis die zuletzt festgeschriebene Rechnung für die Datumsprüfung (#713)", async () => {
    await formats.saveNumberFormats(actor, { invoice: "RE-{JJJJ}-{NNNN}", quote: QUOTE });
    expect(await lastFinalizedByCircle()).toEqual({});
    // Entwurf zählt noch nicht
    await invoiceDraft("2026-12-01");
    expect(await lastFinalizedByCircle()).toEqual({});
    const nr1 = await finalizeNew("2026-11-09");
    expect(await lastFinalizedByCircle()).toEqual({
      2026: { number: nr1, issueDate: "2026-11-09" },
    });
    // Rückdatierte Rechnung wird danach die zuletzt festgeschriebene Rechnung des Kreises
    const nr2 = await finalizeNew("2026-10-01");
    expect(await lastFinalizedByCircle()).toEqual({
      2026: { number: nr2, issueDate: "2026-10-01" },
    });
  });
});
