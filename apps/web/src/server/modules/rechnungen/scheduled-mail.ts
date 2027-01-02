import { type Bundesland, berlinDateHour, sendTimeLabel, suggestedSendTime, kontaktMitEmpfaenger } from "@haben/core";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { MailError, MailUnresolvedError } from "../mail/index.ts";
import { ruecknahmeVon, UEBERNAHME_ZURUECKGENOMMEN } from "./fremdrechnung-ruecknahme.ts";
import { replacedByNumber } from "./quote-revision.ts";

/*
 * Geplanter Versand (#4062): der Eintrag je Dokument, sein Stand und wer gerade sendet. Planen und Senden stehen in
 * scheduled-mail-run.ts. Vor jedem Versand, zum Termin wie von Hand, geht der Eintrag in einer eigenen Transaktion auf
 * `sending`; nur wer ihn so übernimmt, sendet.
 */

const mails = schema.scheduledMails;
type Row = typeof mails.$inferSelect;

/** Festgeschriebene Rechnung (auch Storno und Korrektur) oder festgeschriebenes Angebot */
export interface MailDocument {
  kind: "rechnung" | "angebot";
  id: string;
}

const column = (doc: MailDocument) => (doc.kind === "rechnung" ? mails.invoiceId : mails.quoteId);
export const documentColumns = (doc: MailDocument) => (doc.kind === "rechnung" ? { invoiceId: doc.id } : { quoteId: doc.id });
export const documentOf = (row: Pick<Row, "invoiceId" | "quoteId">): MailDocument =>
  row.invoiceId ? { kind: "rechnung", id: row.invoiceId } : { kind: "angebot", id: row.quoteId! };

/** Nicht hinausgegangen oder ungeklärt: steht unter „Zu erledigen“ und lässt sich neu senden oder verwerfen */
const UNSENT = ["failed", "unresolved"] as const;
/** Wartet auf den Termin oder auf den Nutzer, niemand sendet gerade */
const WAITING = ["planned", ...UNSENT] as const;
const OPEN = [...WAITING, "sending"] as const;
/** Sicher nicht hinausgegangen: Ist das Dokument überholt, ist nichts mehr zu tun. Ein ungeklärter Versand bleibt dagegen ungeklärt */
export const DROPPABLE: Row["status"][] = ["planned", "failed"];

/** Der Eintrag, wie ihn die Seite zeigte, von der eine Aktion kommt; null, wenn dort keiner stand */
export type SeenMail = { id: string; unresolved: boolean } | null;

/** Der Mailserver kann die Nachricht schon haben; Haben sendet sie deshalb nicht von selbst noch einmal */
export const UNRESOLVED_NOTE = "Der Versand wurde unterbrochen. Ob die E-Mail hinausging, ist ungeklärt; frag nach, bevor du sie noch einmal sendest.";
const SENDING = "Die geplante E-Mail wird gerade gesendet. Lade die Seite gleich neu.";
const OUTDATED = "Die geplante E-Mail ist schon gesendet, zurückgenommen oder entfallen. Lade die Seite neu.";
const NOW_UNRESOLVED = "Ob die geplante E-Mail schon hinausging, ist inzwischen ungeklärt. Lade die Seite neu und frag nach, bevor du sie noch einmal sendest.";

/**
 * Der offene Eintrag des Dokuments, gesperrt bis zum Ende der Transaktion; wirft, wenn ihn gerade jemand sendet. Ging der gezeigte
 * (`seen`) inzwischen hinaus oder ist das ungeklärt, schickte ein altes Formular sonst eine zweite E-Mail.
 */
export async function lockOpen(tx: Tx, doc: MailDocument, seen: SeenMail = null): Promise<Row | null> {
  const [row] = await tx
    .select()
    .from(mails)
    .where(and(eq(column(doc), doc.id), inArray(mails.status, [...OPEN])))
    .for("update");
  if (row?.status === "sending") throw new MailError(SENDING);
  if (seen && row?.id !== seen.id) throw new MailError(OUTDATED);
  if (row?.status === "unresolved" && !seen?.unresolved) throw new MailError(NOW_UNRESOLVED);
  return row ?? null;
}

/** Warum ein geplanter Versand dieses Dokuments nicht mehr hinausgehen soll; null, wenn nichts dagegen spricht */
export async function dropReason(doc: MailDocument): Promise<string | null> {
  if (doc.kind === "angebot") {
    const next = await replacedByNumber(doc.id);
    if (next) return `Das Angebot ist ersetzt durch ${next}.`;
    const [quote] = await db.select({ decision: schema.quotes.decision }).from(schema.quotes).where(eq(schema.quotes.id, doc.id));
    return quote?.decision ? `Das Angebot ist ${quote.decision}.` : null;
  }
  // Nach einer Korrektur ginge die Rechnung allein hinaus, mit dem alten Betrag. Der Grund nennt das Storno, sonst die erste Korrektur
  const { invoices } = schema;
  const [successor] = await db
    .select({ number: invoices.number, kind: invoices.kind })
    .from(invoices)
    .where(and(eq(invoices.correctsId, doc.id), inArray(invoices.kind, ["storno", "korrektur"]), eq(invoices.status, "final")))
    .orderBy(desc(eq(invoices.kind, "storno")), invoices.createdAt)
    .limit(1);
  if (successor) return `Die Rechnung ist ${successor.kind === "storno" ? "storniert" : "korrigiert"} mit ${successor.number}.`;
  return (await ruecknahmeVon(doc.id)) ? UEBERNAHME_ZURUECKGENOMMEN : null;
}

/** Dieser Server sendet nichts Geplantes (scheduler.ts). Planen geht trotzdem: Auf derselben Datenbank kann eine andere Instanz senden */
const schedulerOff = () => process.env.HABEN_SCHEDULER === "off";

/**
 * Was am Dokument über den geplanten Versand steht: der offene Eintrag oder der Vermerk, wenn der letzte entfiel. Null, wenn nichts
 * geplant ist, der Versand zurückgenommen wurde oder schon im Protokoll steht. Ein überholtes Dokument gilt sofort als entfallen, auch
 * bevor der nächste Lauf es einträgt.
 */
export async function scheduledMailOf(doc: MailDocument, now = new Date()) {
  const [row] = await db
    .select()
    .from(mails)
    .where(eq(column(doc), doc.id))
    .orderBy(desc(mails.createdAt))
    .limit(1);
  if (!row || row.status === "sent" || row.status === "cancelled") return null;
  const reason = DROPPABLE.includes(row.status) ? await dropReason(doc) : null;
  return {
    id: row.id,
    status: reason ? ("dropped" as const) : row.status,
    note: reason ?? row.note,
    label: sendTimeLabel(row.sendAt, now),
    to: row.recipient,
    schedulerOff: schedulerOff(),
  };
}

export type ScheduledMail = NonNullable<Awaited<ReturnType<typeof scheduledMailOf>>>;

/**
 * Für das Formular: der vorgeschlagene Termin und, wenn schon einer geplant ist oder scheiterte, der gewählte Inhalt. Null, wenn sich
 * für das Dokument nichts mehr planen lässt.
 */
export async function scheduleDraft(doc: MailDocument, now = new Date()) {
  if (await dropReason(doc)) return null;
  const [row] = await db
    .select()
    .from(mails)
    .where(and(eq(column(doc), doc.id), inArray(mails.status, [...WAITING])));
  const [company] = await db.select({ bundesland: schema.company.bundesland }).from(schema.company);
  const draft = { suggestion: suggestedSendTime(now, (company?.bundesland as Bundesland | null) ?? null), schedulerOff: schedulerOff() };
  if (!row) return { ...draft, planned: null };
  return {
    ...draft,
    planned: {
      id: row.id,
      unresolved: row.status === "unresolved",
      // Nach einem gescheiterten Versand wählt das Formular keinen Termin vor: Wer neu sendet, meint meist sofort
      time: row.status === "planned" ? berlinDateHour(row.sendAt) : null,
      to: row.recipient,
      subject: row.subject,
      body: row.body,
      copyToMe: row.copyToMe,
      ansprechpartnerCopy: row.contactPersonCopy,
      attachmentIds: row.attachmentIds,
    },
  };
}

/** Nimmt einen geplanten Versand zurück oder verwirft die Meldung über einen, der nicht hinausging */
export async function cancelScheduledMail(actor: string, doc: MailDocument, seen: SeenMail = null): Promise<void> {
  await withActor(actor, async (tx) => {
    const row = await lockOpen(tx, doc, seen);
    if (!row) throw new MailError("Für dieses Dokument ist kein Versand geplant.");
    await tx.update(mails).set({ status: "cancelled", note: null, updatedAt: new Date() }).where(eq(mails.id, row.id));
  });
}

/** Trägt ein, was aus einem übernommenen Eintrag wurde */
export async function settle(actor: string, id: string, status: Row["status"], note: string | null, now = new Date()): Promise<void> {
  await withActor(actor, (tx) =>
    tx
      .update(mails)
      .set({ status, note, updatedAt: now })
      .where(and(eq(mails.id, id), eq(mails.status, "sending"))),
  );
}

/**
 * Versand von Hand: übernimmt zuerst einen geplanten, damit nicht beide senden. Gelingt der Versand, entfällt der geplante mit einem
 * Vermerk, eine Meldung über einen gescheiterten ist erledigt. Ging sicher nichts hinaus, steht der Eintrag wieder da wie zuvor.
 */
export async function sendByHand<T extends { ok: boolean; unresolved?: true }>(
  actor: string,
  doc: MailDocument,
  seen: SeenMail,
  deliver: () => Promise<T>,
): Promise<T> {
  const held = await withActor(actor, async (tx) => {
    const row = await lockOpen(tx, doc, seen);
    if (row) await tx.update(mails).set({ status: "sending", note: null, updatedAt: new Date() }).where(eq(mails.id, row.id));
    return row;
  });
  if (!held) return deliver();
  const notSent = (unresolved: boolean) =>
    unresolved ? settle(actor, held.id, "unresolved", UNRESOLVED_NOTE) : settle(actor, held.id, held.status, held.note);
  const result = await deliver().catch(async (error: unknown) => {
    await notSent(error instanceof MailUnresolvedError);
    throw error;
  });
  if (!result.ok) await notSent(result.unresolved === true);
  else if (held.status === "planned") await settle(actor, held.id, "dropped", "Schon vorher gesendet.");
  else await settle(actor, held.id, "cancelled", null);
  return result;
}

/**
 * Gescheiterte, liegengebliebene und ungeklärte für „Zu erledigen“, der älteste Termin zuerst. Wie in scheduledMailOf gilt ein
 * gescheiterter zu einem überholten Dokument sofort als entfallen, auch bevor der nächste Lauf es einträgt.
 */
export async function failedScheduledMails(now = new Date()) {
  const { invoices, quotes } = schema;
  const rows = await db
    .select({
      invoiceId: mails.invoiceId,
      quoteId: mails.quoteId,
      sendAt: mails.sendAt,
      status: mails.status,
      note: mails.note,
      number: sql<string>`coalesce(${invoices.number}, ${quotes.number})`,
      customer: sql<string>`coalesce(${invoices.buyer}->>'name', ${quotes.buyer}->>'name', '')`,
      recipientName: sql<string | null>`${invoices.buyer} -> 'empfaenger' ->> 'name'`,
    })
    .from(mails)
    .leftJoin(invoices, eq(invoices.id, mails.invoiceId))
    .leftJoin(quotes, eq(quotes.id, mails.quoteId))
    .where(inArray(mails.status, [...UNSENT]))
    .orderBy(mails.sendAt, mails.createdAt);
  const superseded = await Promise.all(rows.map(async (row) => DROPPABLE.includes(row.status) && (await dropReason(documentOf(row))) !== null));
  const open = rows.filter((_, i) => !superseded[i]);
  return open.map(({ invoiceId, quoteId, sendAt, status, note, customer, recipientName, ...rest }) => ({
    ...documentOf({ invoiceId, quoteId }),
    ...rest,
    customer: kontaktMitEmpfaenger(customer, recipientName),
    unresolved: status === "unresolved",
    label: sendTimeLabel(sendAt, now),
    note: note ?? "",
  }));
}
