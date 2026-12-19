import { spawn } from "node:child_process";

/**
 * Setzt die Datenbanken aller Server eines E2E-Laufs gleichzeitig zurück und migriert sie (reset-db.ts, db:migrate).
 * Playwright startet die Server aus `webServer` nacheinander; einzeln brauchte jeder dafür einige Sekunden, bei 20 Servern
 * über eine Minute. Der erste Server ruft dieses Skript auf (playwright.config.ts), die übrigen starten danach nur noch.
 */

type Datenbank = { DATABASE_URL: string; MIGRATION_DATABASE_URL: string };

const datenbanken = JSON.parse(process.env.E2E_VORBEREITEN ?? "[]") as Datenbank[];
// Mehr gleichzeitig bringt auf den 4 vCPU der Runner nichts, jede Migration ist ein eigener Bun-Prozess
const GLEICHZEITIG = 6;

function vorbereiten(datenbank: Datenbank): Promise<void> {
  return new Promise((fertig, fehler) => {
    const kind = spawn("bun e2e/reset-db.ts && bun run db:migrate", {
      shell: true,
      env: { ...process.env, ...datenbank },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let ausgabe = "";
    kind.stdout.on("data", (teil: Buffer) => (ausgabe += teil));
    kind.stderr.on("data", (teil: Buffer) => (ausgabe += teil));
    kind.on("error", fehler);
    kind.on("exit", (code) => {
      if (code === 0) return fertig();
      const name = new URL(datenbank.MIGRATION_DATABASE_URL || datenbank.DATABASE_URL).pathname.slice(1);
      fehler(new Error(`Vorbereiten von ${name} schlug fehl (Code ${code}):\n${ausgabe}`));
    });
  });
}

const offen = [...datenbanken];
await Promise.all(
  Array.from({ length: Math.min(GLEICHZEITIG, offen.length) }, async () => {
    for (let datenbank = offen.shift(); datenbank; datenbank = offen.shift()) await vorbereiten(datenbank);
  }),
);
console.log(`${datenbanken.length} Datenbanken zurückgesetzt und migriert`);
