/** Neuer Passkey nur kurz nach der Anmeldung (server/auth.ts); denselben Code meldet Better Auth nach 24 Stunden selbst */
export const SESSION_NOT_FRESH = "Einen Passkey fügst du nur in den ersten fünf Minuten nach der Anmeldung hinzu. Melde dich ab und wieder an.";

/**
 * Deutsche Sätze zu den Fehlercodes von Better Auth und @better-auth/passkey; deren eigene Meldungen sind englisch
 * („Invalid email or password“, „Previously registered“). Codes stehen im Ergebnis der Client-Aufrufe (`error.code`).
 */
const meldungen: Record<string, string> = {
  SESSION_NOT_FRESH,
  INVALID_EMAIL_OR_PASSWORD: "E-Mail-Adresse oder Passwort stimmen nicht.",
  INVALID_PASSWORD: "Das Passwort stimmt nicht.",
  INVALID_CODE: "Der Code stimmt nicht oder ist abgelaufen.",
  INVALID_TWO_FACTOR_COOKIE: "Die Anmeldung ist abgelaufen. Melde dich erneut mit Passwort oder Passkey an.",
  INVALID_BACKUP_CODE: "Der Wiederherstellungscode stimmt nicht oder wurde bereits verwendet.",
  TOTP_REUSED: "Dieser Code wurde bereits verwendet. Warte auf den nächsten Code deiner App.",
  TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE: "Zu viele Versuche. Beginne die Anmeldung erneut.",
  ACCOUNT_TEMPORARILY_LOCKED: "Zu viele Versuche. Warte 15 Minuten und melde dich erneut an.",
  // Im Browser (WebAuthn, @simplewebauthn): derselbe Authenticator ist für das Konto schon eingetragen
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: "Dieses Gerät hat schon einen Passkey für dein Konto.",
  ERROR_CEREMONY_ABORTED: "Abgebrochen.",
  AUTH_CANCELLED: "Abgebrochen.",
  PASSKEY_NOT_FOUND: "Diesen Passkey kennt Haben nicht. Nimm einen anderen oder melde dich mit Passwort an.",
  AUTHENTICATION_FAILED: "Die Anmeldung mit dem Passkey hat nicht geklappt.",
  CHALLENGE_NOT_FOUND: "Die Anfrage ist abgelaufen. Bitte noch einmal versuchen.",
};

type AuthFehler = { code?: string; message?: string; status?: number };

/** Der deutsche Satz zu einem bekannten Code oder zum Ratenlimit; sonst undefined */
export function bekannterAuthFehler(error: AuthFehler): string | undefined {
  return meldungen[error.code ?? ""] ?? (error.status === 429 ? "Zu viele Versuche. Bitte warte etwas." : undefined);
}

/** Text für die Anzeige: bekannter Code auf Deutsch, sonst die Meldung des Servers (Haben meldet selbst deutsch) oder `rueckfall` */
export function authFehlertext(error: AuthFehler, rueckfall: string): string {
  return bekannterAuthFehler(error) ?? (error.message || rueckfall);
}
