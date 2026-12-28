import { MailUnresolvedError } from "./errors.ts";

/** Womit nodemailer eine Verbindung ohne Antwort meldet; jede Antwort des Servers trägt einen `responseCode` (RFC 5321, 4.2) */
const NO_REPLY = new Set(["ETIMEDOUT", "ECONNECTION", "ESOCKET"]);
/** Fristen von nodemailer, bevor der Server bereit war: Verbindung, Begrüßung und STARTTLS */
const BEFORE_READY = new Set(["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"]);

/**
 * Ob der Empfänger die E-Mail trotz des Fehlers bekommen haben kann: Der Mailserver nimmt sie an, bevor er antwortet (RFC 5321,
 * 4.5.3.2.6). Bleibt die Antwort aus, geht sie bei einem zweiten Versuch vielleicht doppelt hinaus. Im Zweifel gilt sie als ungeklärt.
 */
export function mayHaveArrived(error: unknown): boolean {
  if (error instanceof MailUnresolvedError) return true;
  if (!(error instanceof Error) || !NO_REPLY.has(String(Reflect.get(error, "code")))) return false;
  if (Reflect.get(error, "responseCode") || BEFORE_READY.has(String(Reflect.get(error, "timeoutType")))) return false;
  // Ohne Namen eines Systemaufrufs meldet `ESOCKET` einen gescheiterten TLS-Aufbau, etwa ein abgelaufenes Zertifikat
  // (ein TLS-Fehler mitten in der Übertragung sähe genauso aus, kommt aber praktisch nur bei beschädigten Paketen vor)
  const syscall: unknown = Reflect.get(error, "syscall");
  return Reflect.get(error, "code") === "ESOCKET" ? syscall !== undefined && syscall !== "connect" : true;
}
