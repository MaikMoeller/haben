import { simpleParser, type Attachment } from "mailparser";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { loadFile, sha256Of } from "../../storage.ts";
import { errorCause } from "../mail/index.ts";
import { type InboxConnection, isEmbedded } from "./inbox-imap.ts";

/** Der Abruf aus dem Postfach: was nach dem Ablegen mit einer Mail im Postfach geschieht, und die Hilfen dafür */

type InboxSettings = typeof schema.inboxSettings.$inferSelect;

/** Signaturbilder und eingebettete Logos sind keine Belege */
export const isBeleg = (attachment: Attachment) =>
  !isEmbedded({ type: attachment.contentType, disposition: attachment.contentDisposition, related: Boolean(attachment.related) });

/** Steuerzeichen aus Mail-Kopfzeilen entfernen: Postgres-Text nimmt kein NUL an, und im Beleg stört der Rest */
// biome-ignore lint/suspicious/noControlCharactersInRegex: Steuerzeichen sind hier gesucht
export const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, "");

/**
 * Eine Zeile für das Server-Log, auch mit einem Ordnernamen aus der Zeit, bevor die Einstellungen Umbrüche ablehnten. Nicht
 * in `clean`: Damit entsteht der Schlüssel, an dem der Abruf eine schon abgelegte Mail erkennt.
 */
export const singleLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");

/** Die Ursache statt der Drizzle-Hülle mit der ganzen Abfrage */
export const errorText = (e: unknown) => clean(e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : String(e));

/**
 * Liegt jeder Beleganhang dieser Mail jetzt in Haben vor (Beleg in `documents` und Datei abrufbar)? Nur dann darf die Mail
 * beim Löschen weg. Geprüft wird der Bestand, nicht das Abrufprotokoll: ein Beleg kann seither gelöscht worden sein, und eine
 * andere Mail kann dieselbe Message-ID tragen.
 */
export async function attachmentsStored(source: { bytes: Buffer; tooLarge: boolean }): Promise<boolean> {
  if (source.tooLarge) return false;
  const mail = await simpleParser(source.bytes);
  const hashes = [...new Set(mail.attachments.filter(isBeleg).map((attachment) => sha256Of(new Uint8Array(attachment.content))))];
  if (hashes.length === 0) return false;
  const rows = await db.select({ sha256: schema.documents.sha256 }).from(schema.documents).where(inArray(schema.documents.sha256, hashes));
  // Anhänge aus dem Ausgangsordner liegen nicht als Beleg, sondern als wartende Ausgangsrechnung vor
  const waiting = await db.select({ sha256: schema.inboxOutgoing.sha256 }).from(schema.inboxOutgoing).where(inArray(schema.inboxOutgoing.sha256, hashes));
  const present = new Set([...rows, ...waiting].map((row) => row.sha256));
  for (const hash of hashes) {
    if (!present.has(hash)) return false;
    try {
      await loadFile(hash);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Was nach dem Ablegen mit der Mail geschieht. Verschoben oder gelöscht wird nur, was fehlerfrei abgelegt oder
 * protokolliert ist; gelöscht außerdem nur, wenn jeder Beleganhang in Haben vorliegt. Sonst bleibt sie, als gelesen markiert.
 * Scheitert das Verschieben oder Löschen (etwa wegen eines falschen Zielordners), wird die Mail gelesen markiert und der
 * Fehler zurückgegeben, damit der Abruf nicht an dieser Mail hängen bleibt. Mit „keep“ bleibt jede Mail, wie sie ist, auch eine
 * gescheiterte; der nächste Lauf erkennt sie am Abrufprotokoll (openMails in inbox.ts).
 */
export async function settle(
  connection: InboxConnection,
  settings: InboxSettings,
  uid: number,
  source: { bytes: Buffer; tooLarge: boolean },
  ok: boolean,
): Promise<string | null> {
  if (settings.afterFetch === "keep") return null;
  try {
    if (ok && settings.afterFetch === "move" && settings.archiveFolder) {
      await connection.move(uid, settings.archiveFolder);
      return null;
    }
    if (ok && settings.afterFetch === "delete" && (await attachmentsStored(source))) {
      await connection.remove(uid);
      return null;
    }
  } catch (error) {
    await connection.markSeen(uid);
    return settings.transport === "instance" ? errorCause(error) : errorText(error);
  }
  await connection.markSeen(uid);
  return null;
}
