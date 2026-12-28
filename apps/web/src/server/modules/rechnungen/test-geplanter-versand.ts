import { berlinInstant } from "@haben/core";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { leeren, setupTestDb } from "../../test-db.ts";
import type { UmsatzStand } from "./umsatzgrenze.ts";
import type { MailDocument } from "./scheduled-mail.ts";

/* Gemeinsamer Aufbau für die Tests zum geplanten Versand (#4062): eine festgeschriebene Rechnung und ein nachgebauter Mailserver */

export const actor = "test-user";
export const jetzt = new Date("2026-05-11T20:40:00Z");
export const termin = { date: "2026-05-12", hour: 8 };
export const faellig = berlinInstant(termin.date, termin.hour)!;
export const spaeter = (stunden: number) => new Date(faellig.getTime() + stunden * 3_600_000);
export const nachricht = { to: "einkauf@nordwerk.example", subject: "Ihre Rechnung", body: "Anbei wie besprochen.", copyToMe: true };
export const lines = [{ description: "Beratung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }];
export const postfachVoll = async () => {
  throw new Error("Postfach voll");
};

interface Gesendet {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  attachments?: { filename: string }[];
}

interface Umgebung {
  sql: postgres.Sql;
  rechnungen: typeof import("./index.ts");
  stammdaten: typeof import("../stammdaten/index.ts");
  contactId: string;
  rechnung: MailDocument;
  sent: Gesendet[];
  /** Was der nachgebaute Mailserver während des Versands tut, etwa warten oder scheitern */
  beimSenden: () => Promise<void>;
}

/** Was nur eine Testdatei aus dem Inneren anderer Module einbinden darf (scripts/modulgrenzen) */
interface Fremdes {
  mailTransport: () => Promise<{ setMailTransportForTests: (create: () => { sendMail: (message: Gesendet) => Promise<unknown> }) => void }>;
  umsatzStand: UmsatzStand;
}

/** Richtet die Umgebung für die umgebende Testgruppe ein; gefüllt ist sie erst in den Tests */
export function versandUmgebung({ mailTransport, umsatzStand }: Fremdes) {
  const u = { sent: [] as Gesendet[], beimSenden: async () => {} } as unknown as Umgebung;

  beforeAll(async () => {
    u.sql = await setupTestDb();
    u.rechnungen = await import("./index.ts");
    u.stammdaten = await import("../stammdaten/index.ts");
    (await mailTransport()).setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: Gesendet) => {
          await u.beimSenden();
          u.sent.push(message);
          return transport.sendMail(message);
        },
      };
    });
  }, 30_000);

  afterAll(async () => {
    await u.sql?.end();
  });

  beforeEach(async () => {
    u.sent.length = 0;
    u.beimSenden = async () => {};
    await leeren(u.sql)`truncate scheduled_mails, mail_log, mail_settings, order_confirmations, quote_lines, quotes, quote_number_counters, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await u.sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456',
              '198/113/10010', 'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    u.contactId = (
      await u.stammdaten.createContact(actor, {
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
        defaultFormat: null,
      })
    ).id;
    await (await import("../mail/index.ts")).saveMailSettings(actor, {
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
    const draft = await u.rechnungen.createDraft(actor, {
      contactId: u.contactId,
      issueDate: "2026-05-11",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines,
    });
    u.rechnung = { kind: "rechnung", id: (await u.rechnungen.finalizeInvoice(actor, draft.id, umsatzStand)).id };
  }, 30_000);
  const planen = (doc = u.rechnung, when = termin) => u.rechnungen.planMail(actor, doc, nachricht, when, jetzt);
  const lauf = (now = faellig) => u.rechnungen.runDueScheduledMails(now);
  const stand = async (doc = u.rechnung, now = jetzt) => u.rechnungen.scheduledMailOf(doc, now);
  const angebot = async (overrides = {}): Promise<MailDocument> => {
    const draft = await u.rechnungen.createQuoteDraft(actor, {
      contactId: u.contactId,
      issueDate: "2026-05-01",
      validUntil: "2026-05-31",
      serviceFrom: null,
      serviceTo: null,
      note: "",
      lines,
      ...overrides,
    });
    return { kind: "angebot", id: (await u.rechnungen.finalizeQuote(actor, draft.id)).id };
  };
  return { u, planen, lauf, stand, angebot };
}
