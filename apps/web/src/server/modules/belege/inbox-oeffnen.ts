import { decrypt } from "../../crypto.ts";
import { env } from "../../env.ts";
import { errorCause, graphTokenProvider, storedGraph } from "../mail/index.ts";
import { errorText } from "./inbox-danach.ts";
import { GRAPH_FEHLT, type InboxSettings, inboxSettingsSchema } from "./inbox-einstellungen.ts";
import { graphConnector } from "./inbox-graph.ts";
import { type Connector, type InboxConnection, imapConnect, InboxError } from "./inbox-imap.ts";

/** Der Abruf aus dem Postfach: das Postfach auf dem eingestellten oder vorgegebenen Weg öffnen, und die Fehlertexte dazu */

/** Im Test ein Postfach im Speicher statt IMAP oder Graph */
const testHook: { connector: Connector | null } = { connector: null };

export function setInboxConnectorForTests(next: Connector | null): void {
  testHook.connector = next;
}

/**
 * Öffnet einen Ordner des Postfachs auf dem eingestellten Weg. Für Microsoft 365 meldet sich Haben mit der App aus dem
 * E-Mail-Versand an; ist der auf SMTP umgestellt, bricht der Abruf mit einer Meldung ab.
 */
export async function opener(settings: InboxSettings): Promise<(folder: string) => Promise<InboxConnection>> {
  // Nach dem Entfernen einer Vorgabe greifen die Abrufregeln wieder mit dem früheren Eingangsordner.
  if (settings.transport !== "instance" && !inboxSettingsSchema.safeParse(settings).success)
    throw new InboxError("Bitte den Zugang zum Belegpostfach und die Ordner prüfen.");
  if (settings.transport === "graph") {
    const mail = await storedGraph();
    if (mail?.transport !== "graph") throw new InboxError(GRAPH_FEHLT);
    const test = testHook.connector;
    if (test) return (folder) => test(settings, "", folder);
    return graphConnector(settings.username, { tokenProvider: graphTokenProvider(mail) });
  }
  if (settings.transport === "instance") {
    const config = env();
    const port = config.HABEN_MAIL_IMAP_PORT!;
    const connection = {
      ...settings,
      username: config.HABEN_MAIL_IMAP_USER!,
      host: config.HABEN_MAIL_IMAP_HOST!,
      port,
      secure: config.HABEN_MAIL_IMAP_SECURE ?? port !== 143,
    };
    // Eine neu vorgegebene Ordnerwahl darf weder Ziel- noch Ausgangsordner zum Eingang machen.
    const checked = inboxSettingsSchema.safeParse({ ...connection, transport: "imap" });
    if (!checked.success) throw new InboxError(checked.error.issues[0]!.message);
    return (folder) => (testHook.connector ?? imapConnect)(connection, config.HABEN_MAIL_IMAP_PASSWORD!, folder);
  }
  const password = new TextDecoder().decode(decrypt(settings.ciphertext!));
  return (folder) => (testHook.connector ?? imapConnect)(settings, password, folder);
}

const NO_STARTTLS = /does not support STARTTLS/i;

/** Meldung beim Verbinden: ein Server ohne STARTTLS bekommt eine verständliche Erklärung statt der englischen der Bibliothek */
export function connectErrorText(e: unknown): string {
  const text = errorText(e);
  // Nur die Meldung von imapflow bei doSTARTTLS ohne Angebot des Servers; ein gescheiterter Handshake (Zertifikat) bleibt, wie er ist
  if (NO_STARTTLS.test(text)) {
    return "Der Server bietet kein STARTTLS an. Wähle „TLS“ (meist Port 993) oder einen Server mit STARTTLS; ohne Verschlüsselung ruft Haben kein Postfach ab.";
  }
  return text;
}

/** Fehler eines Abrufs. Bei einem vorgegebenen Zugang nur Kennungen: Die Antwort des Servers kann das Passwort enthalten. */
export function fetchErrorText({ transport }: InboxSettings, e: unknown): string {
  return transport === "instance" && !NO_STARTTLS.test(errorText(e)) ? errorCause(e) : connectErrorText(e);
}
