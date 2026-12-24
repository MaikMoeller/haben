import { ImapFlow } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { smtpAccess } from "./transport-smtp.ts";
import { decrypt } from "../../crypto.ts";
import { errorCause, logFailure } from "./error-cause.ts";
import { MailError } from "./errors.ts";
import type { MailSettingsRow, OutgoingMail } from "./transport.ts";

/*
 * Ablage gesendeter Mails im eigenen Postfach (#2326): Beim Versand über SMTP landet sonst nichts in „Gesendet“. Haben
 * legt dieselbe Nachricht, die per SMTP hinausging, per IMAP APPEND (RFC 9051, 6.3.12) als gelesen im eingestellten
 * Ordner ab. Microsoft 365 legt selbst ab (saveToSentItems in graph/message.ts). Die Ablage ist Nebensache: Scheitert
 * sie, bleibt der Versand erfolgreich, und der Grund steht im Versandprotokoll.
 */

/** Port 993: TLS ab Verbindungsaufbau, so kommt das Passwort nie im Klartext über die Leitung */
export const IMAP_PORT = 993;

/** Hinweis bei einem vorgegebenen Zugang, dessen Fehler nur im Server-Log stehen */
export const CHECK_INSTANCE = "Bitte die Konfiguration der Instanz prüfen. Details stehen im Server-Log.";

/** Was die Ablage braucht; im Test durch ein Postfach im Speicher ersetzt */
export interface SentFolder {
  /** Nachricht als gelesen in den Ordner legen; den Ordner anlegen, wenn es ihn nicht gibt */
  append(folder: string, raw: Buffer): Promise<void>;
}

/**
 * Die fertige Nachricht (RFC 5322) und ihr Umschlag, damit per SMTP und in den Ordner dieselben Bytes gehen. Dafür baut
 * Haben sie mit demselben MailComposer, den nodemailer beim Versand nutzt; die Blindkopie steht wie dort nur im Umschlag.
 */
export async function zusammensetzen(mail: OutgoingMail): Promise<{ raw: Buffer; envelope: { from: string; to: string[] } }> {
  const node = new MailComposer(mail).compile();
  const raw = await node.build();
  // Umschlag wie nodemailer ihn beim Versand bildet: Absender und alle Empfänger samt Blindkopie
  const { from, to } = node.getEnvelope();
  return { raw, envelope: { from: from || mail.from.address, to } };
}

/** IMAP-Server: eingetragen, sonst der SMTP-Server mit „imap.“ statt „smtp.“ (smtp.example.de → imap.example.de) */
export function imapHostFor(settings: Pick<MailSettingsRow, "imapHost" | "host">): string {
  if (settings.imapHost) return settings.imapHost;
  const host = settings.host ?? "";
  return host.toLowerCase().startsWith("smtp.") ? `imap.${host.slice(5)}` : host;
}

function imapSentFolder(settings: MailSettingsRow): SentFolder {
  return {
    append: async (folder, raw) => {
      const access = settings.managed ? smtpAccess(settings) : null;
      const client = new ImapFlow({
        host: imapHostFor(access ? { host: access.host, imapHost: "" } : settings),
        port: IMAP_PORT,
        secure: true,
        auth: access
          ? { user: access.user, pass: access.password }
          : { user: settings.username ?? "", pass: new TextDecoder().decode(decrypt(settings.ciphertext!)) },
        logger: false,
        // wie beim SMTP-Zugang (transport-smtp.ts): ein nicht erreichbarer Server hält den Versand nicht lange auf
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 60_000,
      });
      // Bricht die Verbindung nach connect() ab (etwa Socket timeout im APPEND), meldet imapflow das als Ereignis „error“
      // und lässt den laufenden Befehl scheitern; ohne Listener würfe emit() außerhalb jeder Promise und beendete den Server
      client.on("error", () => {});
      await client.connect();
      try {
        // imapflow setzt in mailboxCreate und append das Präfix des Namensraums davor (etwa „INBOX.“), list() nennt es mit
        const praefix = client.namespace?.prefix ?? "";
        const vorhanden = (await client.list()).some((box) => box.path === folder || box.path === praefix + folder);
        if (!vorhanden) await client.mailboxCreate(folder);
        const ergebnis = await client.append(folder, raw, ["\\Seen"]);
        if (!ergebnis) throw new MailError(`Der Server hat die Mail nicht in „${folder}“ angenommen.`);
      } finally {
        await client.logout().catch(() => {});
      }
    },
  };
}

/** Austauschbar für Tests */
let sentFolderFactory = (settings: MailSettingsRow): SentFolder => imapSentFolder(settings);

export function setSentFolderForTests(factory: typeof sentFolderFactory | null): void {
  sentFolderFactory = factory ?? imapSentFolder;
}

/** Legt die gesendete Nachricht ab; liefert den Grund, wenn es nicht ging, sonst null. Wirft nie. */
export async function ablegen(settings: MailSettingsRow, raw: Buffer): Promise<string | null> {
  try {
    await sentFolderFactory(settings).append(settings.sentFolder, raw);
    return null;
  } catch (error) {
    if (settings.managed) {
      logFailure("Ablage mit dem E-Mail-Zugang der Instanz", errorCause(error));
      return `Nicht abgelegt. ${CHECK_INSTANCE}`;
    }
    const grund = (error as { responseText?: string }).responseText || (error instanceof Error ? error.message : String(error));
    return `Nicht in „${settings.sentFolder}“ abgelegt: ${grund}`;
  }
}
