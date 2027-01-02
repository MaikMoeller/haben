import { spawn } from "node:child_process";
import { currentRun, dropAbandonedRuns, holdRun } from "../src/server/test-db-lauf.ts";

/**
 * Führt den Befehl eines Eintrags in `webServer` aus und hält dabei die Sperre des Testlaufs (src/server/test-db-lauf.ts):
 * `bun e2e/lauf.ts "<befehl>"`. Vom Anlegen der Datenbanken bis zum Ende der Server gilt der Lauf so als aktiv. Playwright
 * beendet die ganze Prozessgruppe, auch nach einem Abbruch; am Ende löscht e2e/aufraeumen.ts die Datenbanken.
 */
const [command] = process.argv.slice(2);
const url = process.env.E2E_DATABASE_URL;
if (!command || !url) throw new Error('Aufruf mit E2E_DATABASE_URL: bun e2e/lauf.ts "<befehl>"');

const run = currentRun();
if (run) {
  await holdRun(url, run);
  await dropAbandonedRuns(url);
}

const child = spawn(command, { shell: true, stdio: "inherit" });
child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
