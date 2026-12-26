/*
 * E-Mail: Versand mit Protokoll und Einstellungen; Fristen-Erinnerung und Prüfwert-Mail liegen bei finanzamt und auswertungen.
 *
 * Öffentliche Schnittstelle des Moduls: Andere Module, Server Functions und Routen importieren nur von hier
 * (Modulgrenzen, scripts/modulgrenzen/regel.ts).
 */
export {
  baseUrl,
  berlinHour,
  deleteMailSettings,
  escapeHtml,
  lastMails,
  loadMailSettings,
  MailError,
  mailSettingsSchema,
  MAIL_ACTOR,
  mailSettingsSummary,
  mailCommonSchema,
  mailTemplatesSchema,
  mitAbsender,
  putMailTemplates,
  mailTargetChanged,
  saveMailSettings,
  saveMailTemplates,
  send,
  senderName,
  sendTestMail,
  SMTP_PRESETS,
} from "./mail.ts";
export { mailPreferencesSchema, saveMailPreferences, storedGraph } from "./settings.ts";
export { copyAddress, loadReminderSettings, systemRecipient } from "./owner.ts";
export { errorCause, logFailure } from "./error-cause.ts";
export { graphSizeProblem, graphTokenProvider, type TokenProvider } from "./transport-graph.ts";
