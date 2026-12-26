import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, ohneTrigger, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

const absender = "versand@betreiber.example";
const inhaber = "max@firma.example";

/** Mahnung und Angebot wie die Rechnung in mail/instance.test.ts: Der Absender kann dem Betreiber gehören. */
describe.skipIf(!testDatabaseUrl)("Blindkopie bei Mahnung und Angebot mit dem Zugang der Instanz (Postgres, #2758)", () => {
  let sql: postgres.Sql;
  let invoiceMail: typeof import("./invoice-mail.ts");
  let mahnung: string;
  let angebot: string;
  const actor = "inhaber";
  const sent: { to: string; bcc?: string }[] = [];

  beforeAll(async () => {
    sql = await setupTestDb();
    for (const [key, value] of Object.entries({
      HABEN_MAIL_SMTP_HOST: "smtp.betreiber.example",
      HABEN_MAIL_SMTP_PORT: "465",
      HABEN_MAIL_SMTP_SECURE: "true",
      HABEN_MAIL_SMTP_USER: "versand",
      HABEN_MAIL_SMTP_PASSWORD: "geheim-2758",
      HABEN_MAIL_FROM: absender,
    }))
      vi.stubEnv(key, value);
    invoiceMail = await import("./invoice-mail.ts");
    const mail = await import("../mail/mail.ts");
    mail.setMailTransportForTests(() => ({ sendMail: async (message) => void sent.push(message) }));
    const invoices = await import("./index.ts");
    const { createDunning } = await import("./dunning.ts");
    const { finalizeQuote } = await import("./quotes.ts");
    const { createContact } = await import("../stammdaten/contacts.ts");
    await leeren(sql)`truncate mail_log, mail_settings, dunnings, quote_lines, quotes, quote_number_counters, journal_lines, journal_entries, invoice_lines,
      invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into "user"(id, name, email, role) values (${actor}, 'Max', ${inhaber}, 'inhaber')`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const contact = await createContact(actor, {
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
    });
    const beleg = {
      contactId: contact.id,
      issueDate: "2026-09-01",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 as const }],
    };
    const draft = await invoices.createDraft(actor, { ...beleg, paymentTermDays: 14, format: "zugferd" });
    const invoice = await invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
    mahnung = (
      await createDunning(
        actor,
        { invoiceId: invoice.id, level: 1, dueDate: "2026-10-25", fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
        "2026-10-15",
      )
    ).id;
    angebot = (await finalizeQuote(actor, (await invoices.createQuoteDraft(actor, { ...beleg, validUntil: "2026-09-30" })).id)).id;
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await sql?.end();
  });

  const mail = { to: "kunde@example.org", subject: "Beleg", body: "Anbei.", copyToMe: true };
  it.each(["mahnung", "angebot"] as const)("%s: an den Inhaber, nie an den Absender der Instanz, ohne Adresse gar nicht", async (kind) => {
    const entwurf = () => (kind === "mahnung" ? invoiceMail.dunningMailDraft(mahnung) : invoiceMail.quoteMailDraft(angebot));
    const senden = () => (kind === "mahnung" ? invoiceMail.sendDunningMail(actor, mahnung, mail) : invoiceMail.sendQuoteMail(actor, angebot, mail));
    sent.length = 0;
    expect(await entwurf()).toMatchObject({ configured: true, copyPossible: true });
    expect((await senden()).ok).toBe(true);
    expect(sent[0]).toMatchObject({ to: mail.to, bcc: inhaber });
    // Wie bei SSO: kein lokaler Inhaber, keine Antwortadresse
    await ohneTrigger(sql, (tx) => tx`update "user" set locked_at = now()`);
    try {
      expect(await entwurf()).toMatchObject({ configured: true, copyPossible: false });
      expect((await senden()).ok).toBe(true);
      expect(sent[1]?.bcc).toBeUndefined();
    } finally {
      await sql`update "user" set locked_at = null`;
    }
  });
});
