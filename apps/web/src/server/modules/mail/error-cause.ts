import { UserError } from "../../errors.ts";

/**
 * Kennungen, die nodemailer (`originalCode`, `responseCode`, `command`), imapflow (`serverResponseCode`) und Node (`code`) an
 * einen Fehler hängen, etwa `EAUTH`, `ENOTFOUND` oder `AUTHENTICATIONFAILED`. Was nicht so aussieht, bleibt weg.
 */
const CODES = {
  code: /^\w+$/,
  originalCode: /^\w+$/,
  responseCode: /^\d{3}$/,
  command: /^[A-Z]+( [A-Z\d-]+)?$/,
  serverResponseCode: /^[A-Z-]+$/,
};

/** Der Antwortcode ist in IMAP freiwillig (RFC 9051, 7.1). Diese beiden Gründe erkennt imapflow auch ohne ihn. */
const FLAGS = { authenticationFailed: "Anmeldung abgelehnt", mailboxMissing: "Ordner nicht gefunden" };

function codesOf(error: Error): string[] {
  const flags = Object.entries(FLAGS).flatMap(([field, text]) => (Reflect.get(error, field) === true ? [text] : []));
  const codes = Object.entries(CODES).flatMap(([field, pattern]) => {
    const value = String(Reflect.get(error, field) ?? "");
    return pattern.test(value) ? [value] : [];
  });
  return [...flags, ...codes];
}

/**
 * Ursache für das Server-Log, wenn der Zugang aus der Umgebung kommt. Eigene Meldungen stehen ganz da, sonst nur die
 * Kennungen: Die Meldung und die Antwort eines Mailservers können Benutzername und Passwort wiederholen.
 */
export function errorCause(error: unknown): string {
  if (error instanceof UserError) return error.message;
  if (!(error instanceof Error)) return "ohne Kennung";
  // Drizzle verpackt den Fehler der Datenbank in `cause`
  const codes = [error, error.cause].flatMap((e) => (e instanceof Error ? codesOf(e) : []));
  return [...new Set(codes)].join(", ") || `ohne Kennung (${error.name})`;
}

/** Eine Zeile je Fehler: Steuerzeichen und Zeilentrenner, etwa aus einem Ordnernamen, dürfen keine weitere vortäuschen. */
export function logFailure(what: string, reason: string): void {
  console.error(`${what}: ${reason}`.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "));
}
