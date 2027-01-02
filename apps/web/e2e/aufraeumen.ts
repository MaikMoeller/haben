import { currentRun, dropRun } from "../src/server/test-db-lauf.ts";

/** globalTeardown von Playwright: löscht die Datenbanken des Laufs samt Abzügen, auch wenn Tests fehlschlugen */
export default async function aufraeumen(): Promise<void> {
  const run = currentRun();
  if (run && process.env.E2E_DATABASE_URL) await dropRun(process.env.E2E_DATABASE_URL, run);
}
