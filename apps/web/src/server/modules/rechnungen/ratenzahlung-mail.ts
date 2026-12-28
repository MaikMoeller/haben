import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { today } from "../../today.ts";
import { copyAddress, MailError, mitSignatur, send } from "../mail/index.ts";
import { withCurrentBuyer } from "./invoice-document.ts";
import { blindCopy, loadInvoice, type OutgoingMail, outgoingMailSchema, pflichtangaben, signaturVorschau } from "./invoice-mail.ts";
import { listInvoices } from "./invoices.ts";
import { ansprechpartnerEmailOf, empfaengerMitQuelle } from "./mail-empfaenger.ts";
import { belegVersand, mailChoices, markenAbsender } from "./mail-vorlagen.ts";
import { ratenzahlungValues } from "./mail-werte.ts";
import { loadRatenzahlungPdf } from "./ratenzahlung-schreiben.ts";

/*
 * Vereinbarung über Ratenzahlung per E-Mail (#4065), auf demselben Weg wie die Mahnung (invoice-mail.ts): Vorlage der Art
 * „ratenzahlung“ in der Sprache der Rechnung, das gespeicherte Schreiben als Anhang, Eintrag im E-Mail-Protokoll der Rechnung.
 */

async function lade(id: string) {
  const [plan] = await db.select().from(schema.installmentPlans).where(eq(schema.installmentPlans.id, id));
  if (!plan) throw new MailError("Ratenzahlung nicht gefunden.");
  if (plan.liftedOn) throw new MailError("Diese Ratenzahlung ist aufgehoben.");
  // Bezahlt, ausgebucht oder storniert: Das Schreiben forderte Raten, die der Kunde nicht mehr schuldet
  const [listed] = await listInvoices(today(), plan.invoiceId);
  if (!listed || listed.open <= 0) throw new MailError("An dieser Rechnung ist nichts mehr offen, die Ratenzahlung geht nicht mehr hinaus.");
  const invoice = await loadInvoice(plan.invoiceId);
  // `{kunde}` nennt denselben Namen wie das Schreiben
  const buyer = invoice.buyer && (await withCurrentBuyer(db, invoice.buyer, invoice.contactId));
  return { plan, invoice: { ...invoice, buyer }, schreiben: (await loadRatenzahlungPdf(id))! };
}

/** Vorschlag für das Formular. Empfänger ist wie bei der Mahnung die Buchhaltung, nie das Postfach für E-Rechnungen */
export async function ratenzahlungMailDraft(id: string, senderName = "") {
  const { plan, invoice, schreiben } = await lade(id);
  const versand = await belegVersand(invoice);
  const { settings } = versand;
  const templates = mailChoices(versand, "ratenzahlung", invoice.language, ratenzahlungValues(plan.installments, invoice), senderName);
  const empfaenger = await empfaengerMitQuelle(invoice, "mahnung");
  return {
    to: empfaenger.to,
    empfaengerQuelle: empfaenger.quelle,
    subject: templates[0]!.subject,
    body: templates[0]!.body,
    templates,
    ansprechpartnerEmail: ansprechpartnerEmailOf(invoice.buyer),
    ...signaturVorschau(versand, invoice.language),
    attachments: [schreiben.filename],
    absender: markenAbsender(versand),
    configured: Boolean(settings),
    copyPossible: copyAddress(settings) !== "",
  };
}

export async function sendRatenzahlungMail(actor: string, id: string, input: OutgoingMail) {
  const mail = outgoingMailSchema.parse(input);
  const { invoice, schreiben } = await lade(id);
  const { settings, company, marke, signatur } = await belegVersand(invoice);
  if (!settings) throw new MailError("Es ist kein E-Mail-Zugang eingerichtet (Einstellungen › E-Mail-Versand).");
  const ansprechpartner = ansprechpartnerEmailOf(invoice.buyer);
  return send(actor, {
    kind: "ratenzahlung",
    to: mail.to,
    ...(mail.ansprechpartnerCopy && ansprechpartner ? { cc: ansprechpartner } : {}),
    ...blindCopy(mail, settings),
    ...(marke ? { absender: marke } : {}),
    subject: mail.subject,
    ...mitSignatur(mail.body, signatur, pflichtangaben(company, invoice.language)),
    attachments: [{ filename: schreiben.filename, content: schreiben.pdf, contentType: "application/pdf" }],
    invoiceId: invoice.id,
  });
}
