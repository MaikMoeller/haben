import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { MAX_INVOICE_ATTACHMENTS } from "./attachment-limit.ts";

/** Kleinste Datei, die Haben am Inhalt als PDF erkennt; der Text macht jede Datei eindeutig */
const pdf = (text: string) => new TextEncoder().encode(`%PDF-1.4\n% ${text}\n%%EOF\n`);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe.skipIf(!testDatabaseUrl)("Anhänge an wiederkehrenden Rechnungen (Postgres, #2165)", () => {
  let recurring: typeof import("./recurring.ts");
  let templates: typeof import("./recurring-attachments.ts");
  let attachments: typeof import("./attachments.ts");
  let invoices: typeof import("./index.ts");
  let invoiceMail: typeof import("./invoice-mail.ts");
  let mail: typeof import("../mail/mail.ts");
  let storage: typeof import("../../storage.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const sent: { attachments?: { filename: string }[] }[] = [];
  /** Läuft während des Versands, also mitten in einem Lauf */
  let whileSending: (() => Promise<unknown>) | null = null;
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    recurring = await import("./recurring.ts");
    templates = await import("./recurring-attachments.ts");
    attachments = await import("./attachments.ts");
    invoices = await import("./index.ts");
    invoiceMail = await import("./invoice-mail.ts");
    mail = await import("../mail/mail.ts");
    storage = await import("../../storage.ts");
    mail.setMailTransportForTests(() => ({
      sendMail: async (message) => {
        sent.push(message as (typeof sent)[number]);
        await whileSending?.();
        return {};
      },
    }));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    sent.length = 0;
    whileSending = null;
    await leeren(sql)`truncate mail_log, mail_settings, journal_lines, journal_entries, invoice_attachments, invoice_lines, invoices,
      recurring_invoice_attachments, recurring_invoices, quote_default_attachments, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    contactId = await customer("Nordwerk Software GmbH", "buchhaltung@nordwerk.example");
  });

  const customer = async (name: string, email: string) => {
    const stammdaten = await import("../stammdaten/index.ts");
    const address = { strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    return (await stammdaten.createContact(actor, { kundennummer: "", name, email, ...address, ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
  };
  const smtp = () =>
    mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "rechnung@testfirma.example",
      reminderTo: "max@testfirma.example",
      remindersEnabled: false,
      reminderDays: [],
    });
  const templateInput = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}): import("./recurring.ts").RecurringInput => ({
    name: "Wartung Nordwerk",
    active: true,
    contactId,
    format: "zugferd",
    paymentTermDays: 14,
    note: "",
    taxTreatment: "regulaer",
    exemptionReason: "",
    lines: [{ description: "Wartung {monat}", quantity: 1000, unit: "Psch.", unitPrice: 50_000, taxRate: 1900 }],
    recurrence: "P1M",
    nextDate: "2026-09-30",
    endDate: null,
    servicePeriod: "laufend",
    mode: "entwurf",
    ...overrides,
  });
  const template = (overrides: Partial<import("./recurring.ts").RecurringInput> = {}) => recurring.createRecurring(actor, templateInput(overrides));
  const always = (id: string, name: string) => templates.addRecurringAttachment(actor, id, { bytes: pdf(name), filename: `${name}.pdf` });
  const once = (id: string, name: string) => templates.addNextInvoiceAttachment(actor, id, { bytes: pdf(name), filename: `${name}.pdf` });
  const onTemplate = async (id: string) => (await templates.listRecurringAttachments(id)).map((a) => [a.filename, a.nextOnly]);
  /** Anhänge der erzeugten Rechnungen, je Termin */
  const onInvoices = async (id: string) => {
    const rows = await sql<{ id: string; date: string }[]>`select id, recurring_date::text as date from invoices where recurring_id = ${id} order by 2`;
    return Promise.all(rows.map(async (row) => [row.date, (await attachments.listInvoiceAttachments(row.id)).map((a) => a.filename)]));
  };
  /**
   * Eine zweite Verbindung nimmt sich `lock`, dann startet `work`. Erst wenn es auf die Sperre wartet, läuft `meanwhile`, und
   * die zweite Verbindung gibt frei
   */
  async function during<T>(
    lock: (tx: postgres.ReservedSql) => Promise<unknown>,
    work: () => Promise<T>,
    meanwhile: (tx: postgres.ReservedSql) => Promise<unknown> = async () => {},
  ): Promise<T> {
    const holder = await sql.reserve();
    const waiting = async () => (await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`).length;
    try {
      await holder`begin`;
      await lock(holder);
      const working = work();
      working.catch(() => undefined); // gemeldet wird er unten, auch wenn vorher schon etwas anderes scheitert
      await expect.poll(waiting, { timeout: 5_000 }).toBeGreaterThan(0);
      await meanwhile(holder);
      await holder`commit`;
      return await working;
    } finally {
      await holder`rollback`.catch(() => undefined);
      holder.release();
    }
  }
  const stored = (name: string) => storage.loadFile(storage.sha256Of(pdf(name)));

  it("hängt PDFs an die Vorlage, dieselbe Datei nur einmal, mit Audit; Entfernen nimmt die ungenutzte Datei mit", async () => {
    const { id } = await template();
    const agb = await always(id, "AGB");
    await once(id, "Nachweis");
    expect(await once(id, "AGB")).toEqual({ id: agb.id, duplicate: true });
    expect(await onTemplate(id)).toEqual([
      ["AGB.pdf", false],
      ["Nachweis.pdf", true],
    ]);
    expect((await templates.loadRecurringAttachment(agb.id))?.filename).toBe("AGB.pdf");

    await templates.removeRecurringAttachment(actor, id, agb.id);
    expect(await onTemplate(id)).toEqual([["Nachweis.pdf", true]]);
    await expect(stored("AGB")).rejects.toThrow();
    expect(await templates.loadRecurringAttachment(agb.id)).toBeNull();
    const audit = await sql`select action, actor from audit_log where table_name = 'recurring_invoice_attachments' and row_id = ${agb.id} order by id`;
    expect(audit.map((a) => ({ ...a }))).toEqual([
      { action: "INSERT", actor },
      { action: "DELETE", actor },
    ]);
  });

  it("lehnt andere Formate, fremde Vorlagen und den elften Anhang ab, beide Arten zusammen gezählt", async () => {
    const { id } = await template();
    const other = await template({ name: "Hosting" });
    await expect(templates.addRecurringAttachment(actor, id, { bytes: PNG, filename: "bild.png" })).rejects.toThrow(/PDF/);
    await expect(always("00000000-0000-4000-8000-000000000000", "AGB")).rejects.toThrow("Vorlage nicht gefunden.");
    const { id: first } = await always(id, "Datei 0");
    await expect(templates.removeRecurringAttachment(actor, other.id, first)).rejects.toThrow("Anhang nicht gefunden.");
    for (let i = 1; i < MAX_INVOICE_ATTACHMENTS; i++) await (i % 2 ? once : always)(id, `Datei ${i}`);
    await expect(always(id, "Datei 11")).rejects.toThrow("Höchstens 10 Anhänge je Vorlage.");
    await expect(once(id, "Datei 11")).rejects.toThrow("Höchstens 10 Anhänge je Vorlage.");
  });

  it("zwei Zeiträume: Gleichbleibendes geht mit jeder Rechnung, der Anhang des Zeitraums nur mit der ersten, festgeschrieben und versiegelt", async () => {
    await smtp();
    const { id } = await template({ mode: "festschreiben", sendByMail: true });
    await always(id, "AGB");
    await once(id, "Nachweis September");

    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, finalized: 1, mailed: 1, errors: [] });
    expect(await onTemplate(id)).toEqual([["AGB.pdf", false]]);
    expect(await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).toMatchObject({ created: 1, finalized: 1, mailed: 1, errors: [] });

    expect(await onInvoices(id)).toEqual([
      ["2026-09-30", ["AGB.pdf", "Nachweis September.pdf"]],
      ["2026-10-30", ["AGB.pdf"]],
    ]);
    const mailed = [
      ["Rechnung-2026-001-Testfirma.pdf", "AGB.pdf", "Nachweis September.pdf"],
      ["Rechnung-2026-002-Testfirma.pdf", "AGB.pdf"],
    ];
    expect(sent.map((m) => m.attachments?.map((a) => a.filename))).toEqual(mailed);
    const rows = await sql<{ id: string }[]>`select id from invoices order by number`;
    const log = await Promise.all(rows.map(async (row) => (await invoiceMail.mailsForInvoice(row.id)).map((m) => m.attachments)));
    expect(log).toEqual(mailed.map((names) => [names]));

    // Mit der Rechnung gesperrt; dass sie im Siegel stehen, prüft checkIntegrity
    await expect(sql`delete from invoice_attachments where invoice_id = ${rows[0]!.id}`).rejects.toThrow(/festgeschrieben/);
    const [locked] = await sql`select count(*)::int as n from invoice_attachments a join invoices i on i.id = a.invoice_id where i.locked_at is not null`;
    expect(locked!.n).toBe(3);
    const { checkIntegrity } = await import("../auswertungen/index.ts");
    expect((await checkIntegrity("2026-12-31")).problems.filter((p) => p.tabelle === "invoices")).toEqual([]);
  }, 30_000);

  it("holt drei Termine nach: Der Anhang des Zeitraums hängt nur an der ersten Rechnung, der einer anderen Vorlage bleibt", async () => {
    const { id } = await template();
    await always(id, "AGB");
    await once(id, "Nachweis");
    const later = await template({ name: "Hosting", nextDate: "2026-12-31" });
    await once(later.id, "Nachweis Hosting");
    expect(await recurring.runDueRecurring("2026-11-30", kleinunternehmerStand)).toMatchObject({ created: 3, errors: [] });
    expect(await onInvoices(id)).toEqual([
      ["2026-09-30", ["AGB.pdf", "Nachweis.pdf"]],
      ["2026-10-30", ["AGB.pdf"]],
      ["2026-11-30", ["AGB.pdf"]],
    ]);
    // Eine andere Vorlage, die noch nicht dran ist, behält ihren
    expect(await onTemplate(later.id)).toEqual([["Nachweis Hosting.pdf", true]]);
  });

  it("zwei Läufe zugleich hängen jede Datei einmal an", async () => {
    const { id } = await template();
    await always(id, "AGB");
    await once(id, "Nachweis");
    await Promise.all([1, 2].map(() => recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)));
    expect(await onInvoices(id)).toEqual([
      ["2026-09-30", ["AGB.pdf", "Nachweis.pdf"]],
      ["2026-10-30", ["AGB.pdf"]],
    ]);
  });

  it("stellt jemand die Vorlage während des Laufs auf einen anderen Kunden um, bekommt der alte dessen Anhang nicht", async () => {
    await smtp();
    // Anderes Zahlungsziel: sonst kämen beide auf eine Rechnung (#2462)
    await template({ name: "A läuft zuerst", mode: "festschreiben", sendByMail: true, paymentTermDays: 30 });
    const { id } = await template({ name: "B wird umgestellt" });
    const newCustomer = await customer("Südhof GmbH", "post@suedhof.example");
    whileSending = async () => {
      await recurring.updateRecurring(actor, id, templateInput({ name: "B wird umgestellt", contactId: newCustomer }));
      await once(id, "Nachweis Südhof");
    };
    const customers = () => sql<{ contactId: string }[]>`select contact_id as "contactId" from invoices where recurring_id = ${id}`;

    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 2, mailed: 1, errors: [] });
    expect((await customers()).map((r) => r.contactId)).toEqual([newCustomer]);
    expect(await onInvoices(id)).toEqual([["2026-09-30", ["Nachweis Südhof.pdf"]]]);
    expect(await onTemplate(id)).toEqual([]);
  });

  it("stellt jemand die mit zusammengefasste Vorlage während des Versands um, bleibt sein nächster Termin (#2462)", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    await template({ name: "A", ...input });
    const { id } = await template({ name: "B", ...input });
    whileSending = () => recurring.updateRecurring(actor, id, templateInput({ name: "B", ...input, nextDate: "2027-03-31" }));
    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, mailed: 1, errors: [] });
    expect((await recurring.getRecurring(id))!.recurring).toMatchObject({ active: true, nextDate: "2027-03-31" });
  });

  it("speichert jemand die mit zusammengefasste Vorlage mit neuem Abstand, gilt er schon für den nächsten Termin (#2462)", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    await template({ name: "A", ...input });
    const { id } = await template({ name: "B", ...input });
    whileSending = () => recurring.updateRecurring(actor, id, templateInput({ name: "B", ...input, recurrence: "P3M" }));
    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, mailed: 1, errors: [] });
    expect((await recurring.getRecurring(id))!.recurring).toMatchObject({ active: true, nextDate: "2026-12-30" });
  });

  it("verlängert jemand die mit ihrer letzten Rechnung zusammengefasste Vorlage während des Versands, bleibt sie aktiv (#2462)", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    await template({ name: "A", ...input });
    const { id } = await template({ name: "B", ...input, endDate: "2026-09-30" });
    whileSending = () => recurring.updateRecurring(actor, id, templateInput({ name: "B", ...input, nextDate: "2026-10-30" }));
    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, mailed: 1, errors: [] });
    expect((await recurring.getRecurring(id))!.recurring).toMatchObject({ active: true, nextDate: "2026-10-30" });
  });

  it("pausiert jemand die mit zusammengefasste Vorlage während des Versands, bleibt sie pausiert (#2462)", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    await template({ name: "A", ...input });
    const { id } = await template({ name: "B", ...input });
    whileSending = () => recurring.updateRecurring(actor, id, templateInput({ name: "B", ...input, active: false }));
    expect(await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, mailed: 1, errors: [] });
    expect((await recurring.getRecurring(id))!.recurring).toMatchObject({ active: false, nextDate: "2026-10-30" });
  });

  it("speichert jemand die Vorlage zwischen zwei nachgeholten Terminen, bleibt der Hinweis auf die nicht gesendete Rechnung stehen", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    const { id } = await template(input);
    whileSending = async () => {
      whileSending = null;
      await recurring.updateRecurring(actor, id, templateInput({ ...input, note: "Neuer Hinweis" }));
      throw new Error("Postfach voll");
    };
    expect(await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).toMatchObject({ created: 2, finalized: 2, mailed: 1 });
    const saved = (await recurring.getRecurring(id))!.recurring;
    expect(saved.lastError).toMatch(/^Rechnung vom 2026-09-30 festgeschrieben, E-Mail nicht gesendet/);
    expect(saved.nextDate).toBe("2026-11-30");
    const notes = await sql<{ note: string }[]>`select note from invoices where recurring_id = ${id} order by recurring_date`;
    expect(notes.map((r) => r.note)).toEqual(["", "Neuer Hinweis"]);
  });

  it("pausiert jemand die Vorlage zwischen zwei Terminen, entsteht keine weitere Rechnung, und der Hinweis bleibt", async () => {
    await smtp();
    const input = { mode: "festschreiben" as const, sendByMail: true };
    const { id } = await template(input);
    whileSending = async () => {
      await recurring.updateRecurring(actor, id, templateInput({ ...input, active: false }));
      throw new Error("Postfach voll");
    };
    expect(await recurring.runDueRecurring("2026-10-30", kleinunternehmerStand)).toMatchObject({ created: 1, finalized: 1, mailed: 0 });
    const saved = (await recurring.getRecurring(id))!.recurring;
    expect(saved).toMatchObject({ active: false, lastError: expect.stringMatching(/^Rechnung vom 2026-09-30 festgeschrieben, E-Mail nicht gesendet/) });
    expect((await onInvoices(id)).map(([date]) => date)).toEqual(["2026-09-30"]);
  });

  it("ein neues Angebot mit derselben Datei als Standardanhang verklemmt sich nicht mit dem Lauf", async () => {
    const quoteDefaults = await import("./quote-default-attachments.ts");
    const { quoteDraftSchema } = await import("./quote-draft-schema.ts");
    const { createQuoteDraft } = await import("./quote-drafts.ts");
    const { id } = await template();
    await always(id, "AGB");
    await quoteDefaults.addQuoteDefaultAttachment(actor, { bytes: pdf("AGB"), filename: "AGB.pdf" });
    const key = `haben-datei:${storage.sha256Of(pdf("AGB"))}`;
    const quote = await during(
      (tx) => tx`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
      () =>
        createQuoteDraft(
          actor,
          quoteDraftSchema.parse({ contactId, issueDate: "2026-09-30", validUntil: "2026-10-30", serviceFrom: null, serviceTo: null, note: "", lines: [] }),
        ),
      // Wie der Lauf: Er hält die Datei und schreibt dann in die Audit-Kette
      (tx) => tx`update recurring_invoices set note = 'läuft' where id = ${id}`,
    );
    expect(quote.id).toBeTruthy();
  });

  it("wartet der Lauf auf eine Datei, die gerade jemand hochlädt, verklemmen sich beide nicht", async () => {
    const { id } = await template();
    const other = await template({ name: "Hosting", nextDate: "2026-12-31" });
    await always(id, "AGB");
    const key = `haben-datei:${storage.sha256Of(pdf("AGB"))}`;
    const run = await during(
      // Wie beim Hochladen: erst die Sperre auf die Datei, dann die Zeile mit ihrem Eintrag im Audit-Log
      (tx) => tx`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
      () => recurring.runDueRecurring("2026-09-30", kleinunternehmerStand),
      (tx) => tx`update recurring_invoices set note = 'AGB dabei' where id = ${other.id}`,
    );
    expect(run).toMatchObject({ created: 1, errors: [] });
    expect(await onInvoices(id)).toEqual([["2026-09-30", ["AGB.pdf"]]]);
  });

  it("was während des Wartens an die Vorlage kommt, hängt an der Rechnung und geht nicht verloren", async () => {
    const { id } = await template();
    const other = await template({ name: "Hosting", nextDate: "2026-12-31" });
    await once(other.id, "Nachweis");
    const run = await during(
      (tx) => tx`select 1 from recurring_invoices where id = ${id} for update`,
      () => recurring.runDueRecurring("2026-09-30", kleinunternehmerStand),
      (tx) => tx`insert into recurring_invoice_attachments (recurring_id, next_only, filename, mime_type, sha256, size)
        select ${id}, next_only, filename, mime_type, sha256, size from recurring_invoice_attachments where recurring_id = ${other.id}`,
    );
    expect(run).toMatchObject({ created: 1, errors: [] });
    expect(await onInvoices(id)).toEqual([["2026-09-30", ["Nachweis.pdf"]]]);
    expect(await onTemplate(id)).toEqual([]);
  });

  it("Hochladen wartet, solange eine neue Rechnung die Vorlage über ihren Fremdschlüssel hält", async () => {
    const { id } = await template();
    const added = await during(
      (tx) => tx`select 1 from recurring_invoices where id = ${id} for key share`,
      () => once(id, "Nachweis"),
    );
    expect(added.duplicate).toBe(false);
  });

  it("scheitert erst das Anlegen des Entwurfs, bleibt der Anhang des Zeitraums an der Vorlage", async () => {
    const { id } = await template();
    await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand);
    await once(id, "Nachweis Oktober");
    const saved = (await recurring.getRecurring(id))!.recurring;
    const input = recurring.invoiceForDate(saved, "2026-09-30", "de", [], null);
    // Den Termin gibt es schon, es entsteht nichts
    await expect(templates.createRecurringDraft(actor, [{ vorlage: saved, rechnung: input }], "2026-09-30")).resolves.toBeNull();
    expect(await onTemplate(id)).toEqual([["Nachweis Oktober.pdf", true]]);
    expect(await onInvoices(id)).toEqual([["2026-09-30", []]]);
  });

  it("entsteht keine Rechnung, bleibt der Anhang des Zeitraums an der Vorlage", async () => {
    const { id } = await template({ paymentMethod: "lastschrift" });
    await once(id, "Nachweis");
    expect((await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand)).errors[0]).toMatch(/Kein gültiges Lastschriftmandat/);
    expect(await onTemplate(id)).toEqual([["Nachweis.pdf", true]]);
  });

  it("Entfernen an der Vorlage oder am Entwurf lässt die Datei der anderen Seite stehen", async () => {
    const { id } = await template();
    const { id: agb } = await always(id, "AGB");
    await always(id, "Leistungsbeschreibung");
    await recurring.runDueRecurring("2026-09-30", kleinunternehmerStand);
    const [draft] = await sql<{ id: string }[]>`select id from invoices`;

    await templates.removeRecurringAttachment(actor, id, agb);
    expect(await onInvoices(id)).toEqual([["2026-09-30", ["AGB.pdf", "Leistungsbeschreibung.pdf"]]]);
    expect((await stored("AGB")).length).toBeGreaterThan(0);

    await invoices.deleteDraft(actor, draft!.id);
    await expect(stored("AGB")).rejects.toThrow();
    expect((await stored("Leistungsbeschreibung")).length).toBeGreaterThan(0);
  });

  it("Vorlage löschen nimmt ihre Anhänge mit, die Datei nur, wenn sie sonst niemand nutzt", async () => {
    const { id } = await template();
    const other = await template({ name: "Hosting" });
    await always(id, "AGB");
    await once(id, "Nachweis");
    await always(other.id, "AGB");
    expect(await recurring.deleteRecurring(actor, id)).toBe(true);
    expect(await onTemplate(id)).toEqual([]);
    await expect(stored("Nachweis")).rejects.toThrow();
    expect((await stored("AGB")).length).toBeGreaterThan(0);
  });
});
