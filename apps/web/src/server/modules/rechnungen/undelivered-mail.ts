import { and, eq, inArray, isNull, ne, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { invoiceNotWithdrawn } from "../../db/invoice-withdrawn.ts";
import { documentOf, type MailDocument } from "./scheduled-mail.ts";

/*
 * Hinweise auf unzustellbare Mails am Beleg (#4222). Haben findet sie in den Zustellberichten im Postfach (mail/bounces.ts). Der
 * Versandstatus bleibt davon unberührt: Ein Bericht lässt sich fälschen, und ohne Bericht ist eine Mail nicht sicher angekommen.
 */

const { invoices, mailBounces, mailLog, orderConfirmations, quotes } = schema;
const later = alias(mailLog, "later_mail");
const quote = alias(quotes, "mailed_or_newer_quote");
const storno = alias(invoices, "storno");
const festgeschriebene = alias(orderConfirmations, "sent_confirmation");

/** Beleg, an dem der Hinweis steht; bei der Auftragsbestätigung auf Abruf (#4386) das Angebot */
export type UndeliveredDocument = MailDocument | { kind: "auftragsbestaetigung"; id: string };

/** Was hinausging; Nachfassen schickt das Angebot noch einmal mit (#4052) */
const subjectOf = (log: typeof mailLog | typeof later) =>
  sql<"rechnung" | "mahnung" | "ratenzahlung" | "angebot" | "auftragsbestaetigung">`case ${log.kind} when 'nachfassen' then 'angebot' else ${log.kind} end`;

/**
 * Weder abgehakt noch durch einen erneuten Versand überholt. Erneut ist eine Mail nach dem Bericht, auch wenn Haben ihn erst danach las:
 * Er liegt im eigenen Postfach. `least`, falls die Uhr des Mailservers vorgeht; `greatest`, weil ein schneller Bericht vor dem
 * Protokolleintrag der eigenen Mail ankommen kann und sie sonst selbst als erneuter Versand gälte.
 *
 * Erledigt ist der Hinweis auch, wenn der Beleg nicht mehr hinausgeht: Das Angebot ist ersetzt oder beantwortet, die Rechnung storniert.
 * Die Auftragsbestätigung auf Abruf (#4386) steht auch am Angebot, gilt aber, solange es angenommen ist und bis eine festgeschriebene hinausging.
 * Anders als beim geplanten Versand (dropReason) bleibt er nach einer Korrektur stehen, denn zu ihr braucht der Kunde auch das Original.
 */
const isOpen = () =>
  and(
    isNull(mailBounces.dismissedAt),
    notExists(
      db
        .select({ id: quote.id })
        .from(quote)
        .where(
          or(
            and(eq(quote.replacesQuoteId, mailLog.quoteId), eq(quote.status, "final")),
            and(
              eq(quote.id, mailLog.quoteId),
              sql`case ${mailLog.kind} when 'auftragsbestaetigung' then ${quote.decision} is distinct from 'angenommen' else ${quote.decision} is not null end`,
            ),
          ),
        ),
    ),
    notExists(
      db
        .select({ id: later.id })
        .from(later)
        .innerJoin(festgeschriebene, eq(festgeschriebene.id, later.orderConfirmationId))
        .where(and(eq(later.ok, true), eq(mailLog.kind, "auftragsbestaetigung"), eq(festgeschriebene.quoteId, mailLog.quoteId))),
    ),
    notExists(
      db
        .select({ id: storno.id })
        .from(storno)
        .where(and(eq(storno.correctsId, mailLog.invoiceId), eq(storno.kind, "storno"), eq(storno.status, "final"))),
    ),
    invoiceNotWithdrawn(mailLog.invoiceId),
    notExists(
      db
        .select({ id: later.id })
        .from(later)
        .where(
          and(
            eq(later.ok, true),
            sql`${later.createdAt} > greatest(${mailLog.createdAt}, least(${mailBounces.reportedAt}, ${mailBounces.createdAt}))`,
            sql`${subjectOf(later)} = ${subjectOf(mailLog)}`,
            sql`${later.invoiceId} is not distinct from ${mailLog.invoiceId}`,
            sql`${later.quoteId} is not distinct from ${mailLog.quoteId}`,
            sql`${later.orderConfirmationId} is not distinct from ${mailLog.orderConfirmationId}`,
            sql`${later.dunningId} is not distinct from ${mailLog.dunningId}`,
          ),
        ),
    ),
  );

const SPALTE = { rechnung: mailLog.invoiceId, angebot: mailLog.quoteId, auftragsbestaetigung: mailLog.orderConfirmationId };
const ofDocument = (doc: UndeliveredDocument) => eq(SPALTE[doc.kind], doc.id);

/** Offene Hinweise am Beleg, je Mail einer mit den nicht erreichten Empfängern; die jüngste Mail zuerst */
export async function undeliveredMailsOf(doc: UndeliveredDocument) {
  return db
    .select({
      mailId: mailLog.id,
      kind: mailLog.kind,
      recipients: sql<string[]>`array_agg(${mailBounces.recipient} order by ${mailBounces.recipient})`,
      reportedAt: sql<Date>`max(${mailBounces.reportedAt})`.mapWith(mailBounces.reportedAt),
      bounceIds: sql<string[]>`array_agg(${mailBounces.id})`,
    })
    .from(mailBounces)
    .innerJoin(mailLog, eq(mailLog.id, mailBounces.mailLogId))
    .where(and(ofDocument(doc), isOpen()))
    .groupBy(mailLog.id)
    .orderBy(sql`${mailLog.createdAt} desc`);
}
export type UndeliveredMail = Awaited<ReturnType<typeof undeliveredMailsOf>>[number];

/** Offene Hinweise für „Zu erledigen“, einer je Beleg und Art der Mail */
export async function undeliveredMails() {
  const rows = await db
    .select({
      invoiceId: mailLog.invoiceId,
      quoteId: mailLog.quoteId,
      confirmationId: mailLog.orderConfirmationId,
      mail: subjectOf(mailLog),
      number: sql<string>`coalesce(${invoices.number}, ${orderConfirmations.number}, ${quotes.number})`,
      recipients: sql<string[]>`array_agg(distinct ${mailBounces.recipient})`,
      reportedAt: sql<Date>`max(${mailBounces.reportedAt})`.mapWith(mailBounces.reportedAt),
    })
    .from(mailBounces)
    .innerJoin(mailLog, eq(mailLog.id, mailBounces.mailLogId))
    .leftJoin(invoices, eq(invoices.id, mailLog.invoiceId))
    .leftJoin(quotes, eq(quotes.id, mailLog.quoteId))
    .leftJoin(orderConfirmations, eq(orderConfirmations.id, mailLog.orderConfirmationId))
    .where(isOpen())
    .groupBy(mailLog.invoiceId, mailLog.quoteId, mailLog.orderConfirmationId, subjectOf(mailLog), invoices.number, orderConfirmations.number, quotes.number)
    .orderBy(sql`max(${mailBounces.reportedAt})`);
  return rows.map(({ invoiceId, quoteId, confirmationId, ...rest }) => {
    const doc: UndeliveredDocument = confirmationId ? { kind: "auftragsbestaetigung", id: confirmationId } : documentOf({ invoiceId, quoteId });
    return { ...doc, ...rest };
  });
}

/**
 * Hakt Hinweise ab, die die Seite zeigte; ein inzwischen hinzugekommener bleibt stehen, einer an einem anderen Beleg auch.
 * `ohneBestaetigungen` für „vertrieb“: Die Auftragsbestätigung auf Abruf (#4386) steht am Angebot, ist dieser Rolle aber verschlossen.
 */
export async function dismissUndelivered(actor: string, doc: UndeliveredDocument, bounceIds: string[], { ohneBestaetigungen = false } = {}): Promise<void> {
  await withActor(actor, async (tx) => {
    const shown = tx
      .select({ id: mailBounces.id })
      .from(mailBounces)
      .innerJoin(mailLog, eq(mailLog.id, mailBounces.mailLogId))
      .where(and(ofDocument(doc), inArray(mailBounces.id, bounceIds), ohneBestaetigungen ? ne(mailLog.kind, "auftragsbestaetigung") : undefined));
    await tx
      .update(mailBounces)
      .set({ dismissedAt: new Date() })
      .where(and(inArray(mailBounces.id, shown), isNull(mailBounces.dismissedAt)));
  });
}
