import { desc, eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema } from "../../db/index.ts";
import { melden } from "../webhooks/index.ts";
import { env } from "../../env.ts";
import { errorCause, logFailure } from "./error-cause.ts";
import { MailError } from "./errors.ts";
import { loadReminderSettings, systemRecipient } from "./owner.ts";
import { loadMailSettings } from "./settings.ts";
import { ablegen, CHECK_INSTANCE, zusammensetzen } from "./ablage.ts";
import { type Sender, type OutgoingMail, transportFor } from "./transport.ts";

export { MailError } from "./errors.ts";
export {
  deleteMailSettings,
  loadMailSettings,
  mailCommonSchema,
  mailSettingsSchema,
  mailSettingsSummary,
  mailTemplatesSchema,
  putMailTemplates,
  saveMailSettings,
  saveMailTemplates,
  SMTP_PRESETS,
} from "./settings.ts";
export type { MailSettingsInput, MailTemplatesInput } from "./settings.ts";
export { setMailTransportForTests } from "./transport.ts";
export { setSentFolderForTests } from "./ablage.ts";

/**
 * E-Mail: Einstellungen und Versand mit Protokoll. Erinnerungen an Fristen (finanzamt/fristen-mail.ts) und die
 * Prüfwert-Mail (auswertungen/pruefwert-mail.ts) senden hierüber. Der Versandweg (SMTP, auch Gmail mit
 * App-Passwort, oder Microsoft Graph) steckt hinter `transport.ts`. Der Systemversand nutzt nur die Umgebung.
 */

export const MAIL_ACTOR = "system:mail";

export interface Message {
  kind: "test" | "fristen" | "rechnung" | "mahnung" | "angebot" | "pruefwert";
  /** ein oder mehrere Empfänger, durch Komma getrennt */
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer | string; contentType: string }[];
  reminderKeys?: string[];
  /** Beim Zusammenstellen der Nachricht gewählter Weg für Mails an den Inhaber. */
  systemversand?: boolean;
  invoiceId?: string;
  dunningId?: string;
  quoteId?: string;
}

/** Name im Absender: der eingetragene, sonst der Firmenname, damit Kunden nicht „Haben“ als Absender sehen */
export function senderName(fromName: string, companyName: string): string {
  return fromName.trim() || companyName.trim() || "Haben";
}

type Versand = { error: string | null; sentFolder: string | null; sentFolderError: string | null };

/** Eine Antwort des SMTP-Servers kann Teile eines Zugangs aus der Umgebung enthalten. Sie käme in Protokoll und Oberfläche. */
function sendError(settings: Sender, error: unknown): string {
  if ("system" in settings) {
    logFailure("Systemversand", errorCause(error));
    return "Der Systemversand ist fehlgeschlagen. Bitte den Betreiber fragen.";
  }
  if (settings.managed) {
    logFailure("E-Mail-Zugang der Instanz", errorCause(error));
    return `Der E-Mail-Versand ist fehlgeschlagen. ${CHECK_INSTANCE}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Schickt die Mail über den eingestellten Weg. Mit Ordner für gesendete Mails (nur SMTP, #2326) gehen genau die Bytes
 * hinaus, die Haben danach im Postfach ablegt; ohne Ordner baut nodemailer die Nachricht wie bisher selbst.
 */
async function versenden(settings: Sender, mail: OutgoingMail): Promise<Versand> {
  const ablage = !("system" in settings) && settings.transport === "smtp" && settings.sentFolder !== "";
  try {
    if (!ablage) {
      await transportFor(settings).sendMail(mail);
      return { error: null, sentFolder: null, sentFolderError: null };
    }
    const { raw, envelope } = await zusammensetzen(mail);
    await transportFor(settings).sendMail({ ...mail, raw, envelope });
    const sentFolderError = await ablegen(settings, raw);
    return { error: null, sentFolder: sentFolderError ? null : settings.sentFolder, sentFolderError };
  } catch (e) {
    return { error: sendError(settings, e), sentFolder: null, sentFolderError: null };
  }
}

/** Auch nach einer längeren Prüfung die Zieladresse vor dem Versand neu ermitteln. Kein Ausweichen bei einem Fehler des eigenen Zugangs. */
async function senderFor(message: Message): Promise<Sender | null> {
  const settings = await loadMailSettings();
  if (message.systemversand !== undefined) {
    const gewechselt = message.systemversand !== !settings || (settings && settings.reminderTo !== message.to);
    const gestoppt = settings && ((message.kind === "fristen" && !settings.remindersEnabled) || (message.kind === "pruefwert" && !settings.pruefwertMail));
    if (gewechselt || gestoppt) throw new MailError("Die E-Mail-Einstellungen haben sich geändert. Die Nachricht wurde nicht gesendet.");
  }
  if (settings) return settings;
  if (!["test", "fristen", "pruefwert"].includes(message.kind) || message.cc || message.bcc || message.attachments?.length) return null;
  const { HABEN_SYSTEM_SMTP_URL: system, HABEN_SYSTEM_MAIL_FROM: fromAddress } = env();
  if (!system || !fromAddress || message.to !== (await systemRecipient())) return null;
  return { system, transport: "smtp", fromAddress, fromName: "Haben", replyTo: "" };
}

/** Sendet und protokolliert; Fehler des Servers kommen als Ergebnis zurück, nicht als Ausnahme, ebenso eine gescheiterte Ablage */
export async function send(actor: string, message: Message): Promise<{ ok: boolean; error: string | null; sentFolderError: string | null }> {
  const settings = await senderFor(message);
  if (!settings) throw new MailError("Es ist kein E-Mail-Zugang eingerichtet.");
  // Nur lesen: loadCompany legt die Zeile an und schriebe so beim Versand ins Änderungsprotokoll
  const [company] = await db.select({ name: schema.company.name }).from(schema.company).where(eq(schema.company.id, 1));
  const { error, sentFolder, sentFolderError } = await versenden(settings, {
    from: { name: senderName(settings.fromName, company?.name ?? ""), address: settings.fromAddress },
    to: message.to,
    ...(message.cc ? { cc: message.cc } : {}),
    ...(message.bcc ? { bcc: message.bcc } : {}),
    ...(settings.replyTo ? { replyTo: settings.replyTo } : {}),
    subject: message.subject,
    text: message.text,
    html: message.html,
    ...(message.attachments ? { attachments: message.attachments } : {}),
  });
  await withActor(actor, async (tx) => {
    if (error === null && message.kind === "rechnung" && message.invoiceId) await melden(tx, "rechnung.versendet", message.invoiceId);
    await tx.insert(schema.mailLog).values({
      kind: message.kind,
      transport: settings.transport,
      recipient: message.to,
      subject: message.subject,
      ok: error === null,
      error,
      sentFolder,
      sentFolderError,
      reminderKeys: error === null ? (message.reminderKeys ?? []) : [],
      cc: message.cc ?? null,
      bcc: message.bcc ?? null,
      invoiceId: message.invoiceId ?? null,
      dunningId: message.dunningId ?? null,
      quoteId: message.quoteId ?? null,
      attachments: (message.attachments ?? []).map((a) => a.filename),
    });
  });
  return { ok: error === null, error, sentFolderError };
}

export const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const baseUrl = () => env().BETTER_AUTH_URL.replace(/\/$/, "");

export async function sendTestMail(actor: string) {
  const settings = await loadReminderSettings();
  if (!settings) throw new MailError("Es ist kein E-Mail-Zugang eingerichtet.");
  const text = `Diese Test-Mail kommt von Haben (${baseUrl()}). Der E-Mail-Zugang funktioniert.`;
  return send(actor, {
    kind: "test",
    to: settings.reminderTo,
    systemversand: "system" in settings,
    subject: "Haben: Test-Mail",
    text,
    html: `<p>${escapeHtml(text)}</p>`,
  });
}

/** Stunde in Berlin, damit Erinnerungen nicht nachts kommen */
export const berlinHour = (now: Date) =>
  Number(
    new Intl.DateTimeFormat("de-DE", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).formatToParts(now).find((p) => p.type === "hour")!.value,
  );

export async function lastMails(limit = 5) {
  return db
    .select({
      kind: schema.mailLog.kind,
      subject: schema.mailLog.subject,
      ok: schema.mailLog.ok,
      error: schema.mailLog.error,
      sentFolder: schema.mailLog.sentFolder,
      sentFolderError: schema.mailLog.sentFolderError,
      createdAt: schema.mailLog.createdAt,
    })
    .from(schema.mailLog)
    .orderBy(desc(schema.mailLog.createdAt))
    .limit(limit);
}
