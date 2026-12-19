import { databaseUrlFuer, portFuer } from "../durchlaeufe.ts";

/**
 * Die Umgebung des Hauptservers (playwright.config.ts, webServer) für Aufrufe der Server-Module aus dem Testprozess: dieselbe
 * Datenbank, dieselben Schlüssel und dasselbe DOCUMENTS_DIR, damit Belegdateien dort liegen, wo der Server sie sucht. Vor dem
 * ersten Import eines Moduls setzen; die Module lesen die Umgebung beim ersten Zugriff.
 */
export function serverUmgebung(): void {
  Object.assign(process.env, {
    DATABASE_URL: databaseUrlFuer(),
    BETTER_AUTH_URL: `http://localhost:${portFuer()}`,
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? "e2e-geheimnis-mindestens-zweiunddreissig-zeichen",
    HABEN_ENCRYPTION_KEY: process.env.HABEN_ENCRYPTION_KEY ?? Buffer.alloc(32, 7).toString("base64"),
    DOCUMENTS_DIR: process.env.E2E_DOCUMENTS_DIR ?? "test-results/e2e-belege",
    HABEN_EINVOICE_DIR: new URL("../../../../packages/dokumente", import.meta.url).pathname,
    HABEN_SCHEDULER: "off",
    HABEN_EVATR: "off",
    ERIC_DIR: "test-results/e2e-eric",
  });
}
