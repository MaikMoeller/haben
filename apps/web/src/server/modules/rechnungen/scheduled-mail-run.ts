import { berlinInstant, sendTimeProblem } from "@haben/core";
import { and, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { errorCause, logFailure, MailError, MailUnresolvedError } from "../mail/index.ts";
import { assertMailable, deliverInvoiceMail, deliverQuoteMail, type InvoiceMail, invoiceMailSchema } from "./invoice-mail.ts";
import { documentColumns, documentOf, DROPPABLE, dropReason, lockOpen, type MailDocument, type SeenMail, settle, UNRESOLVED_NOTE } from "./scheduled-mail.ts";

/* Versand planen und zum Termin senden (#4062). Der Stand je Dokument steht in scheduled-mail.ts. */

export const SCHEDULED_MAIL_ACTOR = "system:geplanter-versand";

const mails = schema.scheduledMails;
/** So lange nach dem Termin holt Haben den Versand nach */
const CATCH_UP_MS = 24 * 3_600_000;
/** Länger braucht kein Versand (transport-smtp.ts bricht nach 30 Sekunden ohne Antwort ab): Dann endete der Server mittendrin */
const INTERRUPTED_MS = 15 * 60_000;

const TOO_LATE = "Haben ist zum Termin nicht gelaufen, und der ist mehr als einen Tag vorbei.";
const NOT_COMPOSED = "Haben konnte die E-Mail nicht zusammenstellen. Die Ursache steht im Server-Log.";

/** Plant den Versand oder ändert den geplanten. Geprüft wird jetzt alles, was sonst erst zum Termin auffiele */
export async function planMail(
  actor: string,
  doc: MailDocument,
  input: InvoiceMail,
  { date, hour, seen = null }: { date: string; hour: number; seen?: SeenMail },
  now = new Date(),
): Promise<void> {
  const mail = invoiceMailSchema.parse(input);
  await assertMailable(doc, mail.attachmentIds);
  const problem = sendTimeProblem(date, hour, now) ?? (await dropReason(doc));
  if (problem) throw new MailError(problem);
  const values = {
    sendAt: berlinInstant(date, hour)!,
    status: "planned" as const,
    note: null,
    recipient: mail.to,
    subject: mail.subject,
    body: mail.body,
    copyToMe: mail.copyToMe,
    contactPersonCopy: mail.ansprechpartnerCopy,
    attachmentIds: mail.attachmentIds,
    updatedAt: new Date(),
  };
  await withActor(actor, async (tx) => {
    // Zwei gleichzeitige Klicks legen so nacheinander an und ändern, statt am eindeutigen Index zu scheitern
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`haben:scheduled-mail:${doc.id}`}, 0))`);
    const open = await lockOpen(tx, doc, seen);
    if (open) await tx.update(mails).set(values).where(eq(mails.id, open.id));
    else await tx.insert(mails).values({ ...values, ...documentColumns(doc) });
  });
}

type Outcome = { status: "sent" | "dropped" | "failed" | "unresolved"; note: string | null };

/** Übernimmt den Eintrag, wenn er noch geplant und fällig ist; ein zweiter Lauf bekommt null, ebenso wer ihn inzwischen verschoben findet */
const claim = (id: string, now: Date) =>
  withActor(SCHEDULED_MAIL_ACTOR, async (tx) => {
    const [row] = await tx
      .update(mails)
      // Die Uhrzeit von jetzt, nicht vom Beginn des Laufs: Daran erkennt ein anderer Lauf einen unterbrochenen Versand
      .set({ status: "sending", updatedAt: new Date() })
      .where(and(eq(mails.id, id), eq(mails.status, "planned"), lte(mails.sendAt, now)))
      .returning();
    return row ?? null;
  });

/** Trägt ein, dass ein überholtes Dokument nicht mehr hinausgeht; ein inzwischen geänderter Eintrag bleibt */
async function drop(entry: typeof mails.$inferSelect, now: Date): Promise<boolean> {
  const note = await dropReason(documentOf(entry));
  if (!note) return false;
  const dropped = await withActor(SCHEDULED_MAIL_ACTOR, (tx) =>
    tx
      .update(mails)
      .set({ status: "dropped", note, updatedAt: now })
      .where(and(eq(mails.id, entry.id), eq(mails.status, entry.status)))
      .returning({ id: mails.id }),
  );
  return dropped.length > 0;
}

/** Ging sicher nichts hinaus, steht der Grund am Eintrag; sonst gilt der Versand als ungeklärt */
async function deliver(row: typeof mails.$inferSelect): Promise<Outcome> {
  const doc = documentOf(row);
  const mail = {
    to: row.recipient,
    subject: row.subject,
    body: row.body,
    copyToMe: row.copyToMe,
    ansprechpartnerCopy: row.contactPersonCopy,
    attachmentIds: row.attachmentIds,
  };
  try {
    const send = doc.kind === "rechnung" ? deliverInvoiceMail : deliverQuoteMail;
    const { ok, error, unresolved } = await send(SCHEDULED_MAIL_ACTOR, doc.id, mail);
    if (unresolved) return { status: "unresolved", note: UNRESOLVED_NOTE };
    return ok ? { status: "sent", note: null } : { status: "failed", note: error || "Der Mailserver hat die E-Mail nicht angenommen." };
  } catch (error) {
    if (error instanceof MailUnresolvedError) return { status: "unresolved", note: UNRESOLVED_NOTE };
    if (error instanceof UserError) return { status: "failed", note: error.message };
    logFailure(`Geplanter Versand ${row.id}`, errorCause(error));
    return { status: "failed", note: NOT_COMPOSED };
  }
}

/** Was mit einem übernommenen Eintrag geschieht: entfällt, ist zu spät oder geht hinaus */
async function handle(row: typeof mails.$inferSelect, now: Date): Promise<Outcome> {
  const reason = await dropReason(documentOf(row));
  if (reason) return { status: "dropped", note: reason };
  if (now.getTime() - row.sendAt.getTime() > CATCH_UP_MS) return { status: "failed", note: TOO_LATE };
  return deliver(row);
}

const failure = (id: string, status: "failed" | "unresolved") => `Geplanter Versand ${id}: ${status === "failed" ? "nicht gesendet" : "ungeklärt"}`;

/**
 * Sendet fällige E-Mails und trägt ein, was entfällt. Überholte Dokumente entfallen schon vor ihrem Termin, damit der Vermerk nicht
 * davon abhängt, ob jemand das Dokument öffnet. Was scheitert, wiederholt Haben nicht: Der Mailserver kann die Nachricht schon haben.
 * `errors` steht im Server-Log und nennt deshalb nur den Ausgang; der Grund mit der Antwort des Mailservers steht am Dokument.
 */
export async function runDueScheduledMails(now = new Date()): Promise<{ sent: number; dropped: number; errors: string[] }> {
  const interrupted = await withActor(SCHEDULED_MAIL_ACTOR, (tx) =>
    tx
      .update(mails)
      .set({ status: "unresolved", note: UNRESOLVED_NOTE, updatedAt: now })
      .where(and(eq(mails.status, "sending"), lt(mails.updatedAt, new Date(now.getTime() - INTERRUPTED_MS))))
      .returning({ id: mails.id }),
  );
  const open = await db.select().from(mails).where(inArray(mails.status, DROPPABLE)).orderBy(mails.sendAt, mails.createdAt);
  const result = { sent: 0, dropped: 0, errors: interrupted.map(({ id }) => failure(id, "unresolved")) };
  for (const entry of open) {
    // Was scheiterte oder noch nicht fällig ist, entfällt höchstens; übernommen und gesendet wird nur, was fällig ist
    if (entry.status !== "planned" || entry.sendAt > now) {
      if (await drop(entry, now)) result.dropped++;
      continue;
    }
    const row = await claim(entry.id, now);
    if (!row) continue;
    const { status, note } = await handle(row, now);
    await settle(SCHEDULED_MAIL_ACTOR, row.id, status, note, now);
    if (status === "sent" || status === "dropped") result[status]++;
    else result.errors.push(failure(row.id, status));
  }
  return result;
}
