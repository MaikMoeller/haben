import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * E-Mails je Markenprofil (#245): Absender, Antwortadresse und Vorlagen kommen aus dem Profil des Belegs, was dort leer
 * ist, aus den E-Mail-Einstellungen. Gesendet wird nichts, der Transport ist gemockt; alle Daten sind erfunden.
 */

type Sent = { from: { name: string; address: string }; to: string; bcc?: string; replyTo?: string; subject: string; text: string };

describe.skipIf(!testDatabaseUrl)("E-Mails je Markenprofil (Postgres, #245)", () => {
  let sql: postgres.Sql;
  let invoices: typeof import("./index.ts");
  let quotes: typeof import("./quotes.ts");
  let dunning: typeof import("./dunning.ts");
  let invoiceMail: typeof import("./invoice-mail.ts");
  let mail: typeof import("../mail/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let db: typeof import("../../db/index.ts").db;
  const actor = "test-user";
  const sent: Sent[] = [];
  const zugaenge: { graphMailbox?: string | null; fromAddress: string }[] = [];
  /** Absender, die der gemockte Server ablehnt, wie ein Zugang, der nur die eigene Adresse sendet */
  let abgelehnt = "";
  let contactId: string;
  let studio: string;

  const zugang = {
    host: "smtp.example.com",
    port: 465,
    secure: true,
    username: "max",
    password: "geheim",
    fromAddress: "rechnung@testfirma.example",
    fromName: "Testfirma Rechnungen",
    replyTo: "antwort@testfirma.example",
    reminderTo: "max@testfirma.example",
    remindersEnabled: false,
    reminderDays: [],
  };
  const FIRMA = { from: { name: "Testfirma Rechnungen", address: "rechnung@testfirma.example" }, replyTo: "antwort@testfirma.example" };
  const absender = { mailFromAddress: "hallo@studio.example", mailFromName: "Muster Studio", mailReplyTo: "antwort@studio.example" };
  const STUDIO = { from: { name: "Muster Studio", address: "hallo@studio.example" }, replyTo: "antwort@studio.example" };
  const nachricht = { to: "kunde@example.com", subject: "Betreff", body: "Text" };

  beforeAll(async () => {
    sql = await setupTestDb();
    invoices = await import("./index.ts");
    quotes = await import("./quotes.ts");
    dunning = await import("./dunning.ts");
    invoiceMail = await import("./invoice-mail.ts");
    mail = await import("../mail/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    db = (await import("../../db/index.ts")).db;
    (await import("../mail/mail.ts")).setMailTransportForTests((settings) => {
      zugaenge.push(settings);
      const json = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: Sent) => {
          if (message.from.address === abgelehnt) throw new Error("553 5.7.1 Sender address rejected: not owned by user max");
          sent.push(message);
          return json.sendMail(message);
        },
      };
    });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate mail_log, mail_settings, dunnings, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines,
      invoices, invoice_number_counters, contact_versions, contacts, letterhead_profiles, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    studio = await stammdaten.markenprofilAnlegen(actor, {
      name: "Studio",
      brand: "Muster Studio",
      email: "kontakt@studio.example",
      phone: "",
      website: "",
      bankverbindungId: null,
    });
    contactId = (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "kunde@example.com",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;
    await mail.saveMailSettings(actor, zugang);
  });

  afterEach(() => {
    sent.length = 0;
    zugaenge.length = 0;
    abgelehnt = "";
  });

  const lines = [{ description: "Gestaltung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }];
  async function rechnung(letterheadProfileId: string | null) {
    const draft = await invoices.createDraft(actor, {
      contactId,
      letterheadProfileId,
      issueDate: "2026-09-05",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
    });
    return (await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand)).id;
  }

  async function angebot(letterheadProfileId: string | null) {
    const draft = await invoices.createQuoteDraft(actor, {
      contactId,
      letterheadProfileId,
      issueDate: "2026-09-05",
      validUntil: "2026-10-05",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
    });
    return (await quotes.finalizeQuote(actor, draft.id)).id;
  }

  async function mahnung(invoiceId: string) {
    const { level, dueDate, fee, texts } = (await dunning.dunningDraft(invoiceId, "2026-10-15"))!;
    return (await dunning.createDunning(actor, { invoiceId, level, dueDate, fee, flatFee: false, interest: null, ...texts[level] }, "2026-10-15")).id;
  }

  it("ohne eigene Angaben am Profil gilt für alle Marken der Absender aus den Einstellungen", async () => {
    const id = await rechnung(studio);
    expect((await invoiceMail.invoiceMailDraft(id)).absender).toBeNull();
    await invoiceMail.sendInvoiceMail(actor, id, { ...nachricht, copyToMe: true });
    expect(sent).toMatchObject([{ ...FIRMA, bcc: "rechnung@testfirma.example" }]);
  });

  it("Rechnung, Angebot und Mahnung gehen unter dem Absender ihrer Marke hinaus, die Kopie an dich an deren Adresse", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    const id = await rechnung(studio);
    expect((await invoiceMail.invoiceMailDraft(id)).absender).toBe("Muster Studio <hallo@studio.example>");
    await invoiceMail.sendInvoiceMail(actor, id, { ...nachricht, copyToMe: true });
    await invoiceMail.sendDunningMail(actor, await mahnung(id), { ...nachricht, copyToMe: true });
    await invoiceMail.sendQuoteMail(actor, await angebot(studio), { ...nachricht, copyToMe: true });
    expect(sent).toMatchObject([1, 2, 3].map(() => ({ ...STUDIO, bcc: "hallo@studio.example" })));
    // Eine Rechnung des Standardprofils bleibt beim Absender der Firma
    const standard = await rechnung(null);
    expect((await invoiceMail.invoiceMailDraft(standard)).absender).toBeNull();
    await invoiceMail.sendInvoiceMail(actor, standard, nachricht);
    expect(sent[3]).toMatchObject(FIRMA);
  });

  it("jedes leere Feld kommt einzeln aus den Einstellungen; auch das Standardprofil kann einen eigenen Absender haben", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, { mailFromAddress: "hallo@studio.example", mailFromName: "", mailReplyTo: "" });
    await invoiceMail.sendInvoiceMail(actor, await rechnung(studio), nachricht);
    expect(sent[0]).toMatchObject({ from: { name: "Testfirma Rechnungen", address: "hallo@studio.example" }, replyTo: "antwort@testfirma.example" });
    const [standard] = await sql`select id from letterhead_profiles where is_default`;
    await stammdaten.markenAbsenderSpeichern(actor, standard!.id, { mailFromAddress: "", mailFromName: "Beratung", mailReplyTo: "" });
    await invoiceMail.sendInvoiceMail(actor, await rechnung(null), nachricht);
    expect(sent[1]).toMatchObject({ from: { name: "Beratung", address: "rechnung@testfirma.example" } });
  });

  it("ist das Profil gelöscht, gelten Absender und Vorlagen des Standardprofils", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    const id = await rechnung(studio);
    await stammdaten.markenprofilLoeschen(actor, studio);
    await invoiceMail.sendInvoiceMail(actor, id, nachricht);
    expect(sent[0]).toMatchObject(FIRMA);
  });

  it("lehnt der Server den Absender der Marke ab, geht nichts hinaus, auch nicht unter dem der Firma; der Fehler steht im Protokoll", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    const id = await rechnung(studio);
    abgelehnt = "hallo@studio.example";
    const result = await invoiceMail.sendInvoiceMail(actor, id, nachricht);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Sender address rejected") });
    expect(sent).toEqual([]);
    const log = await sql`select ok, error from mail_log where invoice_id = ${id}`;
    expect(log).toMatchObject([{ ok: false, error: expect.stringContaining("Sender address rejected") }]);
  });

  it("rät nur bei der Test-Mail der Marke zur Freigabe ihrer Adresse: Am Beleg kann es auch am Empfänger oder am Anhang liegen", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    const meldung = "553 5.7.1 Sender address rejected: not owned by user max";
    abgelehnt = "hallo@studio.example";
    expect((await mail.sendTestMail(actor, studio)).error).toBe(
      `${meldung}. Geht die Test-Mail unter „E-Mail-Versand“ hinaus, erlaubt dein Anbieter hallo@studio.example für diesen Zugang wahrscheinlich nicht.`,
    );
    expect((await invoiceMail.sendInvoiceMail(actor, await rechnung(studio), nachricht)).error).toBe(meldung);
    abgelehnt = "rechnung@testfirma.example";
    expect((await mail.sendTestMail(actor)).error).toBe(meldung);
    // Ohne eigene Adresse sendet die Marke unter der des Zugangs
    await stammdaten.markenAbsenderSpeichern(actor, studio, { ...absender, mailFromAddress: "" });
    expect((await mail.sendTestMail(actor, studio)).error).toBe(meldung);
  });

  it("Test-Mail einer Marke: ihr Absender, an die Adresse für Erinnerungen; die des Zugangs bleibt bei der Firma", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    expect(await mail.sendTestMail(actor, studio)).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ ...STUDIO, to: "max@testfirma.example", subject: "Haben: Test-Mail für „Studio“" });
    // Manche Anbieter ersetzen eine fremde Adresse ohne Meldung; der Text nennt deshalb die erwartete
    expect(sent[0]!.text).toContain("„Studio“: hallo@studio.example.");
    await mail.sendTestMail(actor);
    expect(sent[1]).toMatchObject({ ...FIRMA, subject: "Haben: Test-Mail" });
    await expect(mail.sendTestMail(actor, crypto.randomUUID())).rejects.toThrow(/gibt es nicht mehr/);
    await leeren(sql)`truncate mail_settings`;
    await expect(mail.sendTestMail(actor, studio)).rejects.toThrow("kein E-Mail-Zugang");
  });

  it("Microsoft 365 ohne eigenes Postfach sendet aus dem Postfach der Marke; ein eingetragenes Postfach bleibt", async () => {
    await stammdaten.markenAbsenderSpeichern(actor, studio, absender);
    const graph = {
      transport: "graph" as const,
      graphTenantId: "11111111-2222-3333-4444-555555555555",
      graphClientId: "99999999-8888-7777-6666-555555555555",
      graphAuth: "secret" as const,
      graphMailbox: "",
      clientSecret: "geheim-0815",
      fromAddress: zugang.fromAddress,
      reminderTo: zugang.reminderTo,
      remindersEnabled: false,
      reminderDays: [],
    };
    await mail.saveMailSettings(actor, graph);
    const id = await rechnung(studio);
    await invoiceMail.sendInvoiceMail(actor, id, nachricht);
    await mail.saveMailSettings(actor, { ...graph, clientSecret: "", graphMailbox: "alle@testfirma.example" });
    await invoiceMail.sendInvoiceMail(actor, id, nachricht);
    expect(zugaenge.map((z) => z.graphMailbox || z.fromAddress)).toEqual(["hallo@studio.example", "alle@testfirma.example"]);
  });

  it("Vorlagen der Marke gehen denen der Firma vor, {marke} nennt die Marke, ohne Marke die Firma", async () => {
    await mail.saveMailTemplates(actor, {
      templates: { "rechnung:de": { subject: "{marke}: Rechnung {nummer}", body: "Grüße von {marke} ({firma})" } },
      namedTemplates: [],
      marken: [{ id: studio, templates: { "rechnung:de": { subject: "", body: "Liebe Grüße\n{marke}" }, "angebot:de": { subject: " ", body: "" } } }],
    });
    const eigene = await invoiceMail.invoiceMailDraft(await rechnung(studio));
    expect(eigene).toMatchObject({ subject: "Muster Studio: Rechnung 2026-001", body: "Liebe Grüße\nMuster Studio" });
    const firma = await invoiceMail.invoiceMailDraft(await rechnung(null));
    expect(firma).toMatchObject({ subject: "Testfirma: Rechnung 2026-002", body: "Grüße von Testfirma (Testfirma)" });
    // Leere Vorlagen fallen weg; ohne Angabe zu Marken bleiben deren Vorlagen, ein unbekanntes Profil speichert nichts
    await mail.saveMailTemplates(actor, { templates: {}, namedTemplates: [] });
    await expect(mail.saveMailTemplates(actor, { templates: {}, namedTemplates: [], marken: [{ id: crypto.randomUUID(), templates: {} }] })).rejects.toThrow(
      /gibt es nicht mehr/,
    );
    expect((await stammdaten.markenversandFuerBeleg(db, studio))?.mailTemplates).toEqual({ "rechnung:de": { subject: "", body: "Liebe Grüße\n{marke}" } });
  });

  it("speichert nur gültige Angaben und protokolliert die Änderung am Profil", async () => {
    await expect(stammdaten.markenAbsenderSpeichern(actor, studio, { ...absender, mailFromAddress: "kein-at" })).rejects.toThrow();
    // Kopfzeilen einschmuggeln: Die Adresse fällt schon beim Speichern durch
    await expect(stammdaten.markenAbsenderSpeichern(actor, studio, { ...absender, mailReplyTo: "a@example.com\r\nBcc: b@example.com" })).rejects.toThrow();
    await expect(stammdaten.markenAbsenderSpeichern(actor, crypto.randomUUID(), absender)).rejects.toThrow(/gibt es nicht mehr/);
    await stammdaten.markenAbsenderSpeichern("andere", studio, absender);
    const [log] = await sql`select actor, action from audit_log where table_name = 'letterhead_profiles' and row_id = ${studio} order by id desc limit 1`;
    expect(log).toMatchObject({ actor: "andere", action: "UPDATE" });
  });
});
