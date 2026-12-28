import { UserError } from "../../errors.ts";

/** Fehler beim Einrichten oder Versenden von E-Mails, mit Meldung für den Nutzer */
export class MailError extends UserError {}

/** Der Versand scheiterte, nachdem der Mailserver die Nachricht schon haben konnte: Sie noch einmal zu senden, kann sie verdoppeln (#4062) */
export class MailUnresolvedError extends MailError {}
