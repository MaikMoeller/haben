import { env } from "../../env.ts";
import { localOwnerEmail } from "./recipient.ts";
import { loadMailSettings } from "./settings.ts";
import type { MailSettingsRow } from "./transport.ts";

export async function systemRecipient() {
  return env().HABEN_SYSTEM_SMTP_URL && !env().HABEN_MAIL_FROM ? localOwnerEmail() : null;
}

/**
 * Adresse für „Blindkopie an mich“, leer ohne passende. Eine vorgegebene Absenderadresse kann dem Betreiber gehören, dort
 * landeten sonst alle Rechnungen.
 */
export function copyAddress(settings: MailSettingsRow | null): string {
  if (!settings) return "";
  return settings.managed ? settings.replyTo || settings.reminderTo : settings.fromAddress;
}

/** Dieselben Vorgaben wie beim Einrichten des eigenen Zugangs. Nur für Mails an den Inhaber, nie für Kundenbelege. */
export async function loadReminderSettings() {
  const settings = await loadMailSettings();
  if (settings) return settings.reminderTo ? settings : null;
  const reminderTo = await systemRecipient();
  return reminderTo ? { reminderTo, remindersEnabled: true, reminderDays: [7, 1], pruefwertMail: true, system: true } : null;
}
