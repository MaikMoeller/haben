import { UserError } from "./errors.ts";

/**
 * Frische Anmeldung für Schritte, die eine offene Sitzung dauerhaft wirken lassen: einen OAuth-Client zulassen (#96), einen
 * Passkey hinzufügen, jemanden einladen, ein API-Token anlegen oder reaktivieren, Zugänge von Inhabern ändern, ein Ziel für
 * Mails, Rechnungen oder Ereignisse eintragen, einen Link fürs Kalender-Abo erzeugen oder reaktivieren (#3937). Was Zugang
 * nimmt, geht sonst immer. Gezählt wird ab dem Anlegen der Sitzung, wie bei `freshAge` von Better Auth, das aber für alle
 * Endpunkte gälte.
 */
const FRESH_LOGIN_MS = 5 * 60_000;

export const freshLogin = (signedInAt: Date, now = Date.now()) => now - signedInAt.getTime() < FRESH_LOGIN_MS;

/** `was` beginnt den Satz, etwa „API-Tokens erzeugst du“ */
export function requireFreshLogin(signedInAt: Date, was: string): void {
  if (freshLogin(signedInAt)) return;
  throw new UserError(`${was} zu deiner Sicherheit nur in den ersten fünf Minuten nach der Anmeldung. Bitte melde dich ab und wieder an.`);
}
