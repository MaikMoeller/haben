import { gekuerzterDateiname } from "@haben/core";
import { eq, inArray, or, sql } from "drizzle-orm";
import { simpleParser } from "mailparser";
import { createHash } from "node:crypto";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { DocumentError } from "./document-error.ts";
import { uploadDocument } from "./documents.ts";
import { ablegenAusgang } from "./inbox-ausgang.ts";
import { senderAllowed } from "./inbox-absender.ts";
import { MAX_MAIL_SIZE } from "../../grenzen.ts";
import { clean, errorText, isAccompanying, isBeleg, settle, singleLine } from "./inbox-danach.ts";
import { env } from "../../env.ts";
import { type InboxSettings, loadInboxSettings } from "./inbox-einstellungen.ts";
import { type InboxConnection, InboxError, type MailHead } from "./inbox-imap.ts";
import { fetchErrorText, opener } from "./inbox-oeffnen.ts";
import { cut, FAILED, limitReasons, NO_ATTACHMENTS, retryKey } from "./inbox-protokoll.ts";
import { logFailure } from "../mail/index.ts";

/**
 * Belege per E-Mail: Haben ruft ein Postfach über IMAP oder Microsoft Graph ab, legt die Anhänge ungelesener Mails als
 * Belege ab (E-Rechnungen gelesen, sonst KI-Auslesung wie beim Hochladen) und markiert die Mail
 * danach als gelesen, verschiebt sie in einen Ordner, löscht sie oder lässt sie unverändert, je nach Einstellung. Jede Mail steht mit ihrer Message-ID genau einmal im Abrufprotokoll.
 */

export { InboxError };
export { connectErrorText, setInboxConnectorForTests } from "./inbox-oeffnen.ts";
export {
  deleteInboxSettings,
  inboxSettingsSchema,
  type InboxSettingsInput,
  inboxSummary,
  loadInboxSettings,
  saveInboxSettings,
} from "./inbox-einstellungen.ts";

export const INBOX_ACTOR = "system:belege-mail";

/** Je Lauf höchstens so viele Mails; der Rest folgt beim nächsten Abruf */
const MAX_MESSAGES = 50;

export interface InboxRunResult {
  messages: number;
  documents: number;
  duplicates: number;
  skipped: number;
  /** Mails nicht freigegebener Absender, ungelesen im Postfach gelassen */
  rejected: number;
  /** Mails ohne Anhang, der ein Beleg sein kann, ungelesen im Postfach gelassen */
  withoutReceipt?: number;
  /** Nur mit Ausgangsordner: neue Ausgangsrechnungen, die auf „Übernehmen“ warten */
  outgoing?: number;
}

type Direction = "eingang" | "ausgang";

/** Eintrag von recordFailure: keine Belege, nur der Grund; der Mail kann ein neuer Versuch folgen */
const isRetryable = (row: { skipped: string[]; documentIds: string[] }) => row.documentIds.length === 0 && !!row.skipped[0]?.startsWith(FAILED);
/** Mehr Bytes nimmt der eindeutige Index auf message_id nicht sicher an: PostgreSQL erlaubt 2704 je Eintrag, hier bleibt Platz für retryKey */
const MAX_KEY_BYTES = 2600;
/**
 * Schlüssel in inbox_messages; dieselbe Mail im Ausgangsordner hat einen eigenen, sonst verdrängt die Kopie im Eingang sie. Für eine
 * Kennung, die nicht in den Index passt, steht ihr Hash: Sonst ließe sich weder die Mail noch ihr Fehlschlag speichern
 */
function keyOf(messageId: string, direction: Direction = "eingang"): string {
  const key = cut(direction === "ausgang" ? `ausgang: ${messageId}` : messageId, 998);
  return Buffer.byteLength(key) > MAX_KEY_BYTES ? sha256Key(key) : key;
}
const sha256Key = (content: string | Buffer) => `sha256:${createHash("sha256").update(content).digest("hex")}`;

/**
 * Der Schlüssel, unter dem diese Mail jetzt ins Abrufprotokoll kommt: der erste freie. null, wenn sie schon
 * abgelegt ist. Verarbeitung und Fehlerprotokoll nehmen denselben Schlüssel, sonst verschluckt
 * `onConflictDoNothing` den Eintrag eines Fehlschlags nach einem Nachholen.
 */
async function earlierRows(base: string) {
  const prefix = retryKey(base, 1).slice(0, -1);
  const rows = await db
    .select({
      messageId: schema.inboxMessages.messageId,
      skipped: schema.inboxMessages.skipped,
      documentIds: schema.inboxMessages.documentIds,
    })
    .from(schema.inboxMessages)
    .where(or(eq(schema.inboxMessages.messageId, base), sql`starts_with(${schema.inboxMessages.messageId}, ${prefix})`));
  // Nur Schlüssel aus retryKey; eine andere Mail kann eine Message-ID haben, die genauso beginnt
  return rows.filter((row) => row.messageId === base || /^(?:\)| [1-9]\d*\))$/.test(row.messageId.slice(prefix.length)));
}

async function freeKey(base: string): Promise<string | null> {
  const earlier = await earlierRows(base);
  // inbox_messages ist nur zu ergänzen: der Eintrag eines Fehlschlags bleibt stehen,
  // und wer die Mail wieder auf ungelesen setzt, holt sie unter einem eigenen Schlüssel nach
  if (earlier.some((row) => !isRetryable(row))) return null;
  const taken = new Set(earlier.map((row) => row.messageId));
  if (!taken.has(base)) return base;
  let n = 1;
  while (taken.has(retryKey(base, n))) n++;
  return retryKey(base, n);
}

/** Die Message-ID aus dem Umschlag, gelesen wie die der geladenen Mail (Klammern ergänzt, RFC 2047 dekodiert); leer, wenn die Mail keine hat oder sie sich nicht lesen lässt */
async function envelopeMessageId(raw: string | undefined): Promise<string> {
  if (!raw) return "";
  // Scheitert das Lesen (etwa an einer übergroßen Kopfzeile), darf das nicht den Abruf aller Mails abbrechen
  const mail = await simpleParser(`Message-ID: ${raw.replace(/[\r\n]+/g, " ")}\r\n\r\n`).catch(() => null);
  return clean(mail?.messageId ?? "").trim();
}

/** So viele Mails schlägt eine Abfrage im Abrufprotokoll nach */
const LOOKUP_BATCH = 200;

/** Trennt die neuen Mails des Blocks von denen, die schon im Protokoll stehen; mit „Unverändert lassen“ fallen die abgelegten weg */
async function sortByLog(batch: MailHead[], settings: InboxSettings, direction: Direction) {
  const keyed: { head: MailHead; key: string }[] = [];
  for (const head of batch) {
    const id = await envelopeMessageId(head.messageId);
    keyed.push({ head, key: id && keyOf(id, direction) });
  }
  const { messageId, skipped, documentIds } = schema.inboxMessages;
  const keys = [...new Set(keyed.map(({ key }) => key).filter(Boolean))];
  const rows = await db.select({ messageId, skipped, documentIds }).from(schema.inboxMessages).where(inArray(messageId, keys));
  const earlier = new Map(rows.map((row) => [row.messageId, row]));
  const fresh: MailHead[] = [];
  const known: MailHead[] = [];
  for (const { head, key } of keyed) {
    // Der erste Eintrag einer Mail hat immer den Schlüssel ohne „(nachgeholt)“; nur nach einem Fehlschlag kann es weitere geben (freeKey)
    const row = earlier.get(key);
    if (!row) fresh.push(head);
    else if (settings.afterFetch !== "keep" || (isRetryable(row) && (await freeKey(key)))) known.push(head);
  }
  return { fresh, known };
}

/**
 * Die ungelesenen Mails des Ordners, neue zuerst. Mit „Unverändert lassen“ sind auch alle abgelegten ungelesen und fallen hier
 * vor dem Laden weg. Gescheiterte und nach einem Umstellen die liegen gebliebenen folgen am Ende (`known`), sonst hielten sie neue auf.
 */
async function* openMails(connection: InboxConnection, settings: InboxSettings, direction: Direction): AsyncGenerator<MailHead & { known?: true }> {
  const later: (MailHead & { known: true })[] = [];
  const batch: MailHead[] = [];
  async function* flush() {
    const { fresh, known } = await sortByLog(batch.splice(0), settings, direction);
    later.push(...known.map((head) => ({ ...head, known: true as const })));
    yield* fresh;
  }
  for await (const head of connection.envelopes(await connection.unseen())) {
    batch.push(head);
    if (batch.length === LOOKUP_BATCH) yield* flush();
  }
  yield* flush();
  yield* later;
}

async function processMessage(
  actor: string,
  source: { bytes: Buffer; tooLarge: boolean },
  background: ((work: Promise<void>) => void) | undefined,
  direction: Direction = "eingang",
) {
  const mail = await simpleParser(source.bytes);
  const messageId = messageIdOf(mail, source.bytes);
  const key = await freeKey(keyOf(messageId, direction));
  if (!key) return null;

  const from = mail.from?.value[0];
  const sender = clean(from ? (from.name ? `${from.name} <${from.address ?? ""}>` : (from.address ?? "")) : "");
  const subject = clean(mail.subject ?? "");
  const documentIds: string[] = [];
  const skipped: string[] = [];
  let created = 0;
  let duplicates = 0;
  const attachments = source.tooLarge ? [] : mail.attachments.filter(isBeleg);
  if (source.tooLarge) skipped.push(`Mail größer als ${MAX_MAIL_SIZE / 1024 / 1024} MB, Anhänge bitte einzeln hochladen`);
  for (const [index, attachment] of attachments.entries()) {
    const filename = gekuerzterDateiname(attachment.filename ?? "") || `Anhang-${index + 1}`;
    const file = { bytes: new Uint8Array(attachment.content), filename };
    try {
      if (direction === "ausgang") {
        // Kein Beleg: die Datei wartet in der Liste der Rechnungen, bis der Nutzer die Angaben geprüft hat
        const result = await ablegenAusgang(actor, file, { sender, subject, receivedAt: receivedAtOf(mail) });
        if (result.duplicate) duplicates++;
        else created++;
        continue;
      }
      const result = await uploadDocument(actor, file, { background });
      if (result.duplicate) duplicates++;
      else {
        documentIds.push(result.id);
        created++;
      }
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      if (!isAccompanying(attachment)) skipped.push(error.message);
    }
  }
  if (created + duplicates + skipped.length === 0) skipped.push(NO_ATTACHMENTS);
  await withActor(actor, async (tx) => {
    for (const id of documentIds) {
      // Herkunft am Beleg vermerken, solange er noch nicht gebucht ist
      await tx
        .update(schema.documents)
        .set({ note: `Per E-Mail von ${sender}${subject ? `, Betreff „${subject}“` : ""}`.slice(0, 1000) })
        .where(eq(schema.documents.id, id));
    }
    await tx
      .insert(schema.inboxMessages)
      .values({
        messageId: key,
        sender: sender.slice(0, 500),
        subject: subject.slice(0, 500),
        receivedAt: receivedAtOf(mail),
        direction,
        documentIds,
        duplicates,
        skipped: limitReasons(skipped),
      })
      .onConflictDoNothing({ target: schema.inboxMessages.messageId });
  });
  return { documents: created, duplicates, skipped: skipped.length };
}

function messageIdOf(mail: { messageId?: string }, bytes: Buffer) {
  return clean(mail.messageId ?? "").trim() || sha256Key(bytes);
}

/** Datum laut Kopfzeile; null außerhalb der Jahre 1 bis 9999, denn so ein Datum lehnt die Datenbank ab, auch für den Eintrag des Fehlschlags */
function receivedAtOf(mail: { date?: Date } | null): Date | null {
  // toJSON gibt andere Jahre mit Vorzeichen und sechs Stellen aus, ein ungültiges Datum als null
  return mail?.date && /^(?!0000)\d{4}-/.test(mail.date.toJSON() ?? "") ? mail.date : null;
}

/** Derselbe Fehler, auch wenn darin Zahlen oder Kennungen wechseln, etwa der zufällige Name der Zwischendatei beim Speichern */
function sameFailure(a: string | undefined, b: string): boolean {
  const stable = (text: string) => text.replace(/[0-9a-f]{8,}|\d+/gi, "#");
  return a !== undefined && stable(a) === stable(b);
}

/**
 * Eine Mail, an der die Verarbeitung scheitert, wird mit dem Fehler protokolliert und danach
 * als gelesen markiert. Sonst stünde sie bei jedem Abruf wieder vorn und hielte alle späteren auf. Mit „Unverändert lassen“
 * versucht jeder Abruf sie erneut; derselbe Fehler steht dann nur einmal im Protokoll, und das Ergebnis ist `repeated`.
 */
async function recordFailure(actor: string, settings: InboxSettings, bytes: Buffer, error: unknown, direction: Direction = "eingang") {
  const mail = await simpleParser(bytes).catch(() => null);
  const from = mail?.from?.value[0];
  const base = keyOf(mail ? messageIdOf(mail, bytes) : messageIdOf({}, bytes), direction);
  const key = await freeKey(base);
  if (!key) return { repeated: false };
  const reason = `${FAILED}${errorText(error)}`.slice(0, 1000);
  if (settings.afterFetch === "keep" && (await earlierRows(base)).some((row) => sameFailure(row.skipped[0], reason))) return { repeated: true };
  await withActor(actor, (tx) =>
    tx
      .insert(schema.inboxMessages)
      .values({
        messageId: key,
        sender: clean(from?.address ?? "").slice(0, 500),
        subject: clean(mail?.subject ?? "").slice(0, 500),
        receivedAt: receivedAtOf(mail),
        direction,
        documentIds: [],
        duplicates: 0,
        skipped: [reason],
      })
      .onConflictDoNothing({ target: schema.inboxMessages.messageId }),
  );
  return { repeated: false };
}

/**
 * Freigegebene Mails verarbeiten und danach gelesen markieren, verschieben, löschen oder liegen lassen. Mails anderer Absender und Mails ohne möglichen
 * Beleg bleiben ungelesen; von ihnen werden nur Umschlag und Struktur gelesen und die Anzahl gezählt, nichts gespeichert.
 */
async function fetchFolder(
  settings: InboxSettings,
  open: (folder: string) => Promise<InboxConnection>,
  actor: string,
  background: ((work: Promise<void>) => void) | undefined,
  result: InboxRunResult,
  problems: string[],
  direction: Direction = "eingang",
) {
  const connection = await open(direction === "ausgang" ? settings.outboundFolder! : settings.folder);
  try {
    let handled = 0;
    for await (const { uid, sender, receiptAttachment, known } of openMails(connection, settings, direction)) {
      if (handled >= MAX_MESSAGES) break;
      if (!senderAllowed(sender, settings.allowedSenders)) {
        result.rejected++;
        continue;
      }
      // Ohne möglichen Beleg bleibt die Mail ungelesen und unverändert, wie die eines nicht freigegebenen Absenders
      if (!(receiptAttachment && (await (connection.receipt?.(uid) ?? true)))) {
        result.withoutReceipt = (result.withoutReceipt ?? 0) + 1;
        continue;
      }
      handled++;
      const source = await connection.source(uid);
      let done: Awaited<ReturnType<typeof processMessage>>;
      let ok = true;
      try {
        done = await processMessage(actor, source, background, direction);
      } catch (failure) {
        // Lässt sich nicht einmal der Fehler speichern (Datenbank weg), bricht der Lauf ab und die Mail bleibt ungelesen
        const { repeated } = await recordFailure(actor, settings, source.bytes, failure, direction);
        // Ohne passende Message-ID im Umschlag kommt sie nicht hinter die neuen; zählte sie jedes Mal, hielten 50 davon alle späteren auf
        if (repeated && !known) handled--;
        done = { documents: 0, duplicates: 0, skipped: 1 };
        ok = false;
      }
      // Erst nach dem Ablegen oder Protokollieren
      const problem = await settle(connection, settings, uid, source, ok);
      if (problem) problems.push(problem);
      if (!done) {
        // Ohne Message-ID im Umschlag zeigt erst der Inhalt, dass die liegen gelassene Mail schon abgelegt ist: zählt nicht zu den 50
        if (settings.afterFetch === "keep") handled--;
        continue;
      }
      result.messages++;
      if (direction === "ausgang") result.outgoing = (result.outgoing ?? 0) + done.documents;
      else result.documents += done.documents;
      result.duplicates += done.duplicates;
      result.skipped += done.skipped;
    }
  } finally {
    await connection.close();
  }
}

/** Ruft das Postfach einmal ab: den Ordner für Eingangsrechnungen und, falls eingerichtet, den für Ausgangsrechnungen */
export async function fetchInbox(actor: string, background?: (work: Promise<void>) => void): Promise<InboxRunResult> {
  const saved = await loadInboxSettings();
  const settings = saved && env().HABEN_MAIL_IMAP_FOLDER ? { ...saved, folder: env().HABEN_MAIL_IMAP_FOLDER! } : saved;
  if (!settings) throw new InboxError("Es ist kein Postfach für Belege eingerichtet.");
  const result: InboxRunResult = { messages: 0, documents: 0, duplicates: 0, skipped: 0, rejected: 0 };
  const managed = settings.transport === "instance";
  const cause = (e: unknown) => fetchErrorText(settings, e);
  let error: string | null = null;
  const problems: string[] = [];
  const open = await opener(settings).catch((e: unknown) => {
    error = cause(e);
    return null;
  });
  if (open) {
    try {
      await fetchFolder(settings, open, actor, background, result, problems);
    } catch (e) {
      error = cause(e);
    }
  }
  // Der Ausgangsordner hängt nicht am Eingangsordner: scheitert der eine, wird der andere trotzdem abgerufen
  if (settings.outboundFolder && open) {
    try {
      await fetchFolder(settings, open, actor, background, result, problems, "ausgang");
    } catch (e) {
      error = error ?? `Ausgangsordner „${settings.outboundFolder}“: ${cause(e)}`;
    }
  }
  // Ein Mail, die sich nicht verschieben oder löschen ließ, hält den Abruf nicht an; der Fehler steht danach in lastError
  const settleError = problems[0] ? `${problems[0]}${problems.length > 1 ? ` (und ${problems.length - 1} weitere)` : ""}` : null;
  const problem = error ?? settleError;
  const reason = problem && singleLine(problem);
  if (managed && reason) logFailure("Belegpostfach der Instanz", reason);
  const lastError = managed && reason ? "Bitte die Konfiguration des Belegpostfachs und die Ordner prüfen. Details stehen im Server-Log." : reason;
  const status = { lastRunAt: new Date(), lastRejected: result.rejected, lastWithoutReceipt: result.withoutReceipt ?? 0, lastError };
  await withActor(actor, async (tx) => {
    if (managed)
      await tx
        .insert(schema.inboxSettings)
        .values({ id: 1, transport: "instance", username: "", ...status })
        .onConflictDoUpdate({ target: schema.inboxSettings.id, set: status });
    else await tx.update(schema.inboxSettings).set(status).where(eq(schema.inboxSettings.id, 1));
  });
  if (error) throw new InboxError(`Abruf fehlgeschlagen: ${lastError}`);
  return result;
}

/** Für den stündlichen Hintergrundjob */
export async function runDueInboxFetch(): Promise<InboxRunResult | null> {
  const settings = await loadInboxSettings();
  if (!settings?.enabled) return null;
  return fetchInbox(INBOX_ACTOR, (work) => void work.catch((e: unknown) => console.error("KI-Auslesung", e)));
}
