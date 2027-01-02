import { test } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANDERE_FIRMEN, appDatabaseUrlFuer, FIRMEN_VIELE_PORT, habenFirmen } from "./durchlaeufe.ts";
import { type EigenerServer, starteEigenenServer, warteAufServer } from "./eigener-server.ts";

export const PRODUKTNAME = "Steuerkanzlei Mecklenburg-Vorpommern – Buchhaltungssoftware für Kleinunternehmen";

/** Zweiter Server im Durchlauf „firmen“ mit Suchfeld und eigener Marke. */
export function firmenServer() {
  const command = process.env.E2E_SERVER_COMMAND;
  const adresse = `http://localhost:${FIRMEN_VIELE_PORT}`;
  const viele = [ANDERE_FIRMEN[0]!, ...Array.from({ length: 19 }, (_, i) => ({ name: `Filiale ${i + 1}`, url: `https://filiale${i + 1}.example.de` }))];
  let server: EigenerServer;
  let ordner: string;

  test.skip(!command, "nur gegen den gebauten Server (E2E_SERVER_COMMAND)");

  test.beforeAll(async () => {
    ordner = mkdtempSync(join(tmpdir(), "haben-marke-"));
    writeFileSync(
      join(ordner, "betreiber.toml"),
      `[brand]
name = "${PRODUKTNAME}"

[appearance]
theme = "graphit"
mode = "system"

[[links]]
name = "Zum Kundenportal"
url = "https://portal.example/"
position = "before"
open = "same-tab"
mode = true

[[links]]
name = "Hilfeseite"
url = "https://hilfe.example/"

[[links]]
name = "Archiv der Kanzlei"
url = "https://archiv.example/"
open = "frame"
`,
    );
    writeFileSync(
      join(ordner, "betreiber.css"),
      `:root { --nav-background-color: #14324a; --nav-text: #e3f2ff; }
       :root[data-mode="light"] { --link: #006666; --accent: #0b6e99; --accent-contrast: #ffffff; }
       :root[data-mode="dark"] { --link: #80eeee; --accent: #5cc8f2; --accent-contrast: #0c0d10; }`,
    );
    for (const name of ["symbol", "logo-on-light", "logo-on-dark"]) {
      writeFileSync(
        join(ordner, `${name}.svg`),
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="20" fill="#309080"/></svg>',
      );
    }
    server = starteEigenenServer(command!, {
      port: FIRMEN_VIELE_PORT,
      datenbank: appDatabaseUrlFuer("firmen", "firmen-viele"),
      umgebung: {
        HABEN_BETREIBER_DIR: ordner,
        HABEN_FIRMEN: habenFirmen(adresse, viele),
        // E-Mail-Zugänge der Instanz, nur gegen den geschlossenen lokalen Port
        HABEN_MAIL_SMTP_HOST: "127.0.0.1",
        HABEN_MAIL_SMTP_PORT: "1",
        HABEN_MAIL_SMTP_SECURE: "true",
        HABEN_MAIL_SMTP_USER: "nutzer-smtp-2758",
        HABEN_MAIL_SMTP_PASSWORD: "smtp-test-2758",
        HABEN_MAIL_SMTP_PASSWORD_FILE: "",
        HABEN_MAIL_FROM: "Haben <ausgang@beispiel.example>",
        HABEN_MAIL_IMAP_HOST: "127.0.0.1",
        HABEN_MAIL_IMAP_PORT: "1",
        HABEN_MAIL_IMAP_SECURE: "true",
        HABEN_MAIL_IMAP_USER: "nutzer-imap-2758",
        HABEN_MAIL_IMAP_PASSWORD: "imap-test-2758",
        HABEN_MAIL_IMAP_PASSWORD_FILE: "",
        HABEN_MAIL_IMAP_FOLDER: "Eingang-2758",
      },
    });
    await warteAufServer(server, `${adresse}/login`);
  });

  test.afterAll(() => {
    server?.prozess.kill("SIGKILL");
    if (ordner) rmSync(ordner, { recursive: true, force: true });
  });

  return adresse;
}
