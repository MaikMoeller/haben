import { invoiceFilename, offeneRechnungenFilename } from "@haben/dokumente";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../db/index.ts";
import { today as serverToday } from "../../today.ts";
import { copyAddress, MailError, mitSignatur, send } from "../mail/index.ts";
import { blindCopy, invoiceAttachments, outgoingMailSchema, pflichtangaben, signaturVorschau } from "./invoice-mail.ts";
import { empfaengerMitQuelle } from "./mail-empfaenger.ts";
import { belegVersand, mailChoices, markenAbsender } from "./mail-vorlagen.ts";
import { uebersichtValues } from "./mail-werte.ts";
import { offeneRechnungenZumSenden, type OffeneRechnungenUebersicht, uebersichtBlatt } from "./offene-rechnungen.ts";

/*
 * Übersicht offener Rechnungen per E-Mail (#4060), auf demselben Weg wie Rechnung und Mahnung (invoice-mail.ts): Vorlage der
 * Art „uebersicht“ in der Sprache des Kunden, Absender und Signatur aus seinem Markenprofil, Eintrag im E-Mail-Protokoll am Kontakt.
 */

/** Höchstzahl der Rechnungen, die mit der Übersicht mitgehen */
export const MAX_RECHNUNGEN_ZUR_UEBERSICHT = 50;

export const uebersichtMailSchema = outgoingMailSchema.extend({
  /** Rechnungen aus der Übersicht, deren PDF (und XML) mitgeht */
  attachmentIds: z.array(z.uuid()).max(MAX_RECHNUNGEN_ZUR_UEBERSICHT, `Höchstens ${MAX_RECHNUNGEN_ZUR_UEBERSICHT} Rechnungen als Anhang.`).default([]),
  /** `stand` aus dem Entwurf (offeneRechnungen) */
  stand: z.string().max(100),
});

export type UebersichtMail = z.input<typeof uebersichtMailSchema>;

/** Die Übersicht hat keinen Aussteller, den man festschreibt; das Profil kommt allein vom Kontakt */
const versandFuer = ({ contact }: OffeneRechnungenUebersicht) => belegVersand({ letterheadProfileId: contact.letterheadProfileId });

async function ladeUebersicht(contactId: string, today: string): Promise<OffeneRechnungenUebersicht> {
  const uebersicht = await offeneRechnungenZumSenden(contactId, today);
  if (!uebersicht) throw new MailError("Kontakt nicht gefunden.");
  return uebersicht;
}

/** Vorschlag für das Formular. Empfänger ist wie bei der Mahnung die Buchhaltung, nie das Postfach für E-Rechnungen */
export async function offeneRechnungenMailDraft(contactId: string, senderName = "", today = serverToday()) {
  const uebersicht = await ladeUebersicht(contactId, today);
  const { heute, contact, rechnungen, stand } = uebersicht;
  const versand = await versandFuer(uebersicht);
  const { company, settings } = versand;
  const values = uebersichtValues({ ...uebersicht, language: contact.language, kunde: contact.name });
  const templates = mailChoices(versand, "uebersicht", contact.language, values, senderName);
  const empfaenger = await empfaengerMitQuelle({ buyer: null, contactId }, "mahnung");
  return {
    to: empfaenger.to,
    empfaengerQuelle: empfaenger.quelle,
    subject: templates[0]!.subject,
    body: templates[0]!.body,
    templates,
    ...signaturVorschau(versand, contact.language),
    attachments: [offeneRechnungenFilename({ date: heute, language: contact.language, seller: company })],
    /** Die Rechnungen selbst, zur Auswahl */
    extraAttachments: rechnungen.flatMap(({ id, number, datei }) => (datei ? [{ id, filename: invoiceFilename({ ...datei, number }, "pdf") }] : [])),
    stand,
    absender: markenAbsender(versand),
    configured: Boolean(settings),
    copyPossible: copyAddress(settings) !== "",
  };
}

/** PDF und bei XRechnung das XML der gewählten Rechnungen, in der Reihenfolge der Übersicht */
async function gewaehlteRechnungen({ rechnungen }: OffeneRechnungenUebersicht, ids: string[]) {
  if (ids.length === 0) return [];
  const gewaehlt = rechnungen.filter((r) => r.datei && ids.includes(r.id));
  if (gewaehlt.length !== new Set(ids).size) throw new MailError("Eine gewählte Rechnung steht nicht in der Übersicht. Lade die Seite neu.");
  const rows = await db.select().from(schema.invoices).where(inArray(schema.invoices.id, ids));
  const anhaenge: Awaited<ReturnType<typeof invoiceAttachments>> = [];
  for (const { id, number } of gewaehlt) anhaenge.push(...(await invoiceAttachments({ ...rows.find((row) => row.id === id)!, number })));
  return anhaenge;
}

/** Versand der Übersicht von heute mit den gewählten Rechnungen. Mahnstufe, Buchungen und Rechnungen bleiben unberührt */
export async function sendOffeneRechnungenMail(actor: string, contactId: string, input: UebersichtMail, today = serverToday()) {
  const mail = uebersichtMailSchema.parse(input);
  const uebersicht = await ladeUebersicht(contactId, today);
  // Der Text nennt Datum und offenen Betrag vom Öffnen; ist inzwischen etwas bezahlt oder ein neuer Tag, widerspräche ihm das Blatt
  if (mail.stand !== uebersicht.stand)
    throw new MailError("Datum oder offene Beträge haben sich seit dem Öffnen geändert. Lade die Seite neu und prüfe Betrag und Text.");
  const { settings, company, marke, signatur } = await versandFuer(uebersicht);
  if (!settings) throw new MailError("Es ist kein E-Mail-Zugang eingerichtet (Einstellungen › E-Mail-Versand).");
  const rechnungen = await gewaehlteRechnungen(uebersicht, mail.attachmentIds);
  const { pdf, filename } = await uebersichtBlatt(uebersicht);
  return send(actor, {
    kind: "uebersicht",
    to: mail.to,
    ...blindCopy(mail, settings),
    ...(marke ? { absender: marke } : {}),
    subject: mail.subject,
    ...mitSignatur(mail.body, signatur, pflichtangaben(company, uebersicht.contact.language)),
    attachments: [{ filename, content: Buffer.from(pdf), contentType: "application/pdf" }, ...rechnungen],
    contactId,
  });
}

/** Ob dieser Kunde schon eine Übersicht bekam, ein gescheiterter Versand zählt nicht: Dann führt der Kontakt zum Protokoll, auch wenn nichts mehr offen ist */
export async function uebersichtGesendet(contactId: string): Promise<boolean> {
  return (await db.$count(schema.mailLog, and(eq(schema.mailLog.contactId, contactId), schema.mailLog.ok))) > 0;
}

/** Versand der Übersicht an diesen Kunden, neueste zuerst */
export async function mailsForContact(contactId: string) {
  return db
    .select({
      id: schema.mailLog.id,
      recipient: schema.mailLog.recipient,
      subject: schema.mailLog.subject,
      ok: schema.mailLog.ok,
      error: schema.mailLog.error,
      sentFolder: schema.mailLog.sentFolder,
      sentFolderError: schema.mailLog.sentFolderError,
      attachments: schema.mailLog.attachments,
      createdAt: schema.mailLog.createdAt,
    })
    .from(schema.mailLog)
    .where(eq(schema.mailLog.contactId, contactId))
    .orderBy(desc(schema.mailLog.createdAt));
}
