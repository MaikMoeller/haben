/** Mindestlänge eines lokalen Passworts: für better-auth (server/auth.ts), die Konto-Werkzeuge und die Formulare */
export const PASSWORT_MIN = 12;

/** „Nur mit Passkey anmelden“ (#2280) geht erst ab so vielen Passkeys, damit ein verlorenes Gerät nicht aussperrt */
export const PASSKEYS_NUR_PASSKEY = 2;

/** Höchstlänge eines lokalen Passworts, wie die Vorgabe von better-auth (`maxPasswordLength`), auch für den Link (#2300) */
export const PASSWORT_MAX = 128;

/** Eigener Pfad zum Einlösen eines Links für ein neues Passwort (#2300), neben Better Auth; Server: server/passwort-link.ts */
export const PASSWORT_LINK_PFAD = "/api/auth/password-link";

/**
 * Ein Link für ein neues Passwort gilt nicht (mehr). Der Grund bleibt offen; am häufigsten ist ein zweiter Klick nach dem
 * Einlösen, deshalb steht der zuerst. Für die Seite und die Antwort des Servers.
 */
export const PASSWORT_LINK_UNGUELTIG =
  "Hast du mit diesem Link schon ein Passwort gesetzt? Dann melde dich damit an. Sonst ist er abgelaufen oder zurückgezogen; bitte einen Inhaber um einen neuen.";

/** Grund, wenn die Sitzung nicht per Passkey eröffnet ist: in der Karte Passkeys und als Meldung des Servers */
export const NUR_PASSKEY_ERST_ANMELDEN =
  "Du bist mit Passwort angemeldet. Melde dich einmal mit einem Passkey an, dann kannst du die Anmeldung mit Passwort abschalten.";
