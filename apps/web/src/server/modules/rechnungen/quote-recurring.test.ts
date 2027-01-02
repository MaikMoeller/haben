import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { quoteDocumentFor } from "./quote-document.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Angebote mit laufenden Positionen (Postgres, #4218)", () => {
  let quotes: typeof import("./quotes.ts");
  let invoices: typeof import("./index.ts");
  let recurring: typeof import("./recurring.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let quoteTemplate: typeof import("./recurring-from-quote.ts").quoteTemplate;
  let sql: postgres.Sql;
  const actor = "test-user";
  let contactId: string;

  const line = (unitPrice: number, recurring = false) => ({
    description: recurring ? "Pflege" : "Website",
    quantity: 1000,
    unit: "Psch." as const,
    unitPrice,
    taxRate: 1900 as const,
    recurring,
  });
  const draft = (overrides = {}) => ({
    contactId,
    issueDate: "2026-10-01",
    validUntil: "2026-10-31",
    serviceFrom: null,
    serviceTo: null,
    note: "",
    lines: [line(240_000), line(8900, true)],
    recurrence: "P1M",
    minTermMonths: 12,
    noticePeriod: "P1M",
    ...overrides,
  });
  const festgeschrieben = async (overrides = {}) => quotes.finalizeQuote(actor, (await invoices.createQuoteDraft(actor, draft(overrides))).id);
  const vorlage = (quoteId: string) =>
    recurring.createRecurring(actor, {
      quoteId,
      name: "Pflege",
      active: true,
      contactId,
      format: "zugferd",
      paymentTermDays: 14,
      note: "",
      taxTreatment: "regulaer",
      exemptionReason: "",
      lines: [line(8900)],
      recurrence: "P1M",
      nextDate: "2026-12-01",
      endDate: null,
      servicePeriod: "laufend",
      mode: "entwurf",
      sendByMail: false,
    });

  beforeAll(async () => {
    sql = await setupTestDb();
    quotes = await import("./quotes.ts");
    invoices = await import("./index.ts");
    recurring = await import("./recurring.ts");
    ({ quoteTemplate } = await import("./recurring-from-quote.ts"));
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate recurring_invoices, mail_log, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines, invoices,
      invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank, payment_term_days)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank', 21)`;
    const contact = await contacts.createContact(actor, {
      kundennummer: "10001",
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "einkauf@nordwerk.example",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: "xrechnung-cii",
    });
    contactId = contact.id;
  });

  it("hält die einmalige Summe frei von laufenden Positionen", async () => {
    const quote = await festgeschrieben();
    expect(quote).toMatchObject({ net: 240_000, tax: 45_600, gross: 285_600, recurrence: "P1M", minTermMonths: 12, noticePeriod: "P1M" });
  });

  it("verlangt ein Intervall und Euro", async () => {
    await expect(invoices.createQuoteDraft(actor, draft({ recurrence: null }))).rejects.toThrow(/Intervall/);
    await expect(invoices.createQuoteDraft(actor, draft({ currency: "CHF" }))).rejects.toThrow(/nur in Euro/);
  });

  it("vergisst Intervall und Laufzeit ohne laufende Position", async () => {
    const quote = await invoices.createQuoteDraft(actor, draft({ lines: [line(1000)] }));
    expect(quote).toMatchObject({ recurrence: null, minTermMonths: null, noticePeriod: null });
  });

  it("berechnet in der Rechnung nur das Einmalige und legt die Vorlage nur einmal an", async () => {
    const quote = await festgeschrieben();
    const invoice = await quotes.quoteToInvoice(actor, quote.id, "2026-10-05");
    expect(invoice.net).toBe(240_000);
    await expect(quotes.quoteToInvoice(actor, quote.id, "2026-10-05")).rejects.toThrow(/bereits/);
    const template = await vorlage(quote.id);
    expect(template.quoteId).toBe(quote.id);
    await expect(vorlage(quote.id)).rejects.toThrow(/schon eine wiederkehrende/);
  });

  it("schließt ein Angebot nur mit laufenden Positionen ohne Rechnung ab", async () => {
    const quote = await festgeschrieben({ lines: [line(8900, true)] });
    expect(quote).toMatchObject({ net: 0, gross: 0 });
    await expect(quotes.quoteToInvoice(actor, quote.id, "2026-10-05")).rejects.toThrow(/nur laufende/);
    await vorlage(quote.id);
    const [row] = await invoices.listQuotes("2026-10-05", quote.id);
    expect(row).toMatchObject({ listStatus: "abgerechnet", decision: "angenommen" });
  });

  it("behält beim Kopieren die laufenden Positionen", async () => {
    const quote = await festgeschrieben();
    const copy = await quotes.copyQuote(actor, quote.id, "2026-10-06");
    expect(copy).toMatchObject({ net: 240_000, recurrence: "P1M", minTermMonths: 12, noticePeriod: "P1M" });
    expect(await sql`select recurring from quote_lines where quote_id = ${copy.id} order by position`).toEqual([{ recurring: null }, { recurring: true }]);
  });

  it("zeigt im Angebot beide Summen und bestätigt nur das Einmalige", async () => {
    const quote = await festgeschrieben();
    const { lines } = (await invoices.getQuote(quote.id))!;
    const seller = {} as Parameters<typeof quoteDocumentFor>[2];
    const angebot = quoteDocumentFor(quote, lines, seller, quote.buyer!, quote.number!);
    expect(angebot.totals.gross).toBe(285_600);
    expect(angebot.recurring).toMatchObject({ interval: "P1M", minTermMonths: 12, totals: { gross: 10_591 } });
    const auftrag = quoteDocumentFor(quote, lines, seller, quote.buyer!, quote.number!, { choices: [], withPlan: false });
    expect(auftrag.recurring).toBeUndefined();
    expect(auftrag.lines.map((l) => l.description)).toEqual(["Website"]);
  });

  it("füllt die Vorlage aus den laufenden Positionen und rechnet die Laufzeit ab dem ersten Termin", async () => {
    const quote = await festgeschrieben();
    const { vorlage: vorbelegt } = await quoteTemplate(quote.id);
    expect(vorbelegt).toMatchObject({ recurrence: "P1M", lines: [{ description: "Pflege", unitPrice: 8900 }] });
    expect(await vorlage(quote.id)).toMatchObject({ minTermEnd: "2027-11-30", noticePeriod: "P1M" });
  });

  it("gegliedert entfällt die Zwischensumme mit ihrem Abschnitt: in Auftrag, Teilmenge und Rechnung, nicht in der ungegliederten Vorlage", async () => {
    const lines = [
      { ...line(240_000), heading: "Keller" },
      { ...line(50_000), heading: "Bad", subtotalAfter: true },
      { ...line(30_000), heading: "Flur" },
      { ...line(8900, true), heading: "Pflege" },
      { ...line(70_000), kind: "optional", heading: "Dach", subtotalAfter: true },
    ];
    const zwischensummen = async (groupedNumbering: boolean) => {
      const quote = await festgeschrieben({ lines, groupedNumbering });
      const positionen = (await invoices.getQuote(quote.id))!.lines;
      const auftrag = (selection?: { position: number; quantity: number }[]) =>
        quoteDocumentFor(quote, positionen, {} as never, quote.buyer!, quote.number!, { choices: [], withPlan: false, selection }).lines;
      const invoice = await quotes.quoteToInvoice(actor, quote.id, "2026-10-05");
      return {
        auftrag: auftrag().map((l) => Boolean(l.subtotalAfter)),
        teilmenge: auftrag([{ position: 1, quantity: 1000 }]).map((l) => Boolean(l.subtotalAfter)),
        rechnung: (await sql`select subtotal_after from invoice_lines where invoice_id = ${invoice.id} order by position`).map((r) => r.subtotal_after),
        vorlage: (await quoteTemplate(quote.id)).vorlage.lines.map((l) => l.subtotalAfter),
      };
    };
    // „Dach“ ist nicht gewählt, „Bad“ fehlt in der Teilmenge
    expect(await zwischensummen(true)).toEqual({ auftrag: [false, true, false], teilmenge: [false], rechnung: [false, true, false], vorlage: [true] });
    expect(await zwischensummen(false)).toEqual({ auftrag: [false, true, true], teilmenge: [true], rechnung: [false, true, true], vorlage: [true] });
  });

  it("nimmt die Referenznummern des Angebots in die Vorlage mit (#688)", async () => {
    const quote = await festgeschrieben({ buyerOrderReference: "B-4711", projectReference: "P-12" });
    expect((await quoteTemplate(quote.id)).vorlage).toMatchObject({ buyerOrderReference: "B-4711", projectReference: "P-12" });
  });

  it("rechnet eine gewählte optionale Position neben der laufenden ab, auch nach der Vorlage", async () => {
    const quote = await festgeschrieben({ lines: [{ ...line(50_000), kind: "optional" }, line(8900, true)] });
    await vorlage(quote.id);
    const { setQuoteDecision } = await import("./quote-decision.ts");
    await expect(setQuoteDecision(actor, quote.id, "abgelehnt")).rejects.toThrow(/wiederkehrende/);
    await setQuoteDecision(actor, quote.id, "angenommen", [1]);
    const invoice = await quotes.quoteToInvoice(actor, quote.id, "2026-10-02");
    expect(invoice.net).toBe(50_000);
  });

  it("lehnt einen Positionsrabatt an laufenden Positionen ab: die Vorlage kennt keinen", async () => {
    await expect(festgeschrieben({ lines: [{ ...line(8900, true), discount: { kind: "prozent" as const, value: 1000 } }] })).rejects.toThrow(/keinen Rabatt/);
  });

  const nurOptional = () => festgeschrieben({ lines: [{ ...line(50_000), kind: "optional" }, line(8900, true)] });

  it("legt ohne gewählte Option weder Rechnung noch Auftragsbestätigung ohne Positionen an", async () => {
    const quote = await nurOptional();
    await expect(quotes.quoteToInvoice(actor, quote.id, "2026-10-05")).rejects.toThrow(/optionalen Positionen/);
    const { setQuoteDecision } = await import("./quote-decision.ts");
    await setQuoteDecision(actor, quote.id, "angenommen", []);
    const { confirmationPdf } = await import("./order-documents.ts");
    await expect(confirmationPdf(quote.id)).rejects.toThrow(/nichts zu bestätigen/);
  });

  it("lehnt einen Zahlungsplan ab, wenn keine einmalige Position zur Summe zählt", async () => {
    const paymentPlan = [
      { label: "Anzahlung", due: "", share: { kind: "prozent", value: 3000 } },
      { label: "Rest", due: "", share: { kind: "rest" } },
    ];
    await expect(festgeschrieben({ lines: [line(8900, true)], paymentPlan })).rejects.toThrow(/Zahlungsplan/);
    await expect(festgeschrieben({ lines: [{ ...line(50_000), kind: "optional" }, line(8900, true)], paymentPlan })).rejects.toThrow(/Zahlungsplan/);
  });

  it("verlangt auch neben Einmaligem eine positive laufende Summe", async () => {
    for (const unitPrice of [0, -8900]) {
      await expect(festgeschrieben({ lines: [line(240_000), line(unitPrice, true)] })).rejects.toThrow(/laufenden Positionen muss positiv/);
    }
  });

  it("nimmt die Überschrift des Abschnitts in die Vorlage mit", async () => {
    const quote = await festgeschrieben({ lines: [{ ...line(240_000), heading: "Betreuung" }, line(8900, true)] });
    expect((await quoteTemplate(quote.id)).vorlage.lines[0]).toMatchObject({ heading: "Betreuung" });
  });
});
