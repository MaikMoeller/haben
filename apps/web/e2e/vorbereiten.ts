import { spawn } from "node:child_process";
import { testClient } from "../src/server/test-db-client.ts";
import { createTestDatabase } from "../src/server/test-db-lauf.ts";

/**
 * Setzt die Datenbanken aller Server eines E2E-Laufs zurück und migriert sie (reset-db.ts, db:migrate).
 * Statt alle 10–14 Datenbanken eines Teils einzeln durch alle Migrationen zu schicken, wird pro Server und
 * Rollenpaar nur die erste Datenbank migriert und die übrigen per `CREATE DATABASE … TEMPLATE` geklont.
 * Der erste Eintrag in `webServer` ruft dieses Skript vor e2e/server-gleichzeitig.ts auf (playwright.config.ts).
 */

type Datenbank = { DATABASE_URL: string; MIGRATION_DATABASE_URL: string };

const datenbanken = JSON.parse(process.env.E2E_VORBEREITEN ?? "[]") as Datenbank[];

const migrationsUrl = (datenbank: Datenbank) => new URL(datenbank.MIGRATION_DATABASE_URL || datenbank.DATABASE_URL);

function pruefeDatenbank(datenbank: Datenbank): string {
  const mig = migrationsUrl(datenbank);
  const name = mig.pathname.slice(1);
  if (!/e2e$/i.test(name)) throw new Error(`Die E2E-Datenbank muss auf „e2e“ enden, nicht „${name}“: sie wird geleert.`);
  if (datenbank.MIGRATION_DATABASE_URL) {
    const app = new URL(datenbank.DATABASE_URL);
    if (app.hostname !== mig.hostname || (app.port || "5432") !== (mig.port || "5432") || app.pathname !== mig.pathname)
      throw new Error("DATABASE_URL und MIGRATION_DATABASE_URL müssen dieselbe Testdatenbank verwenden.");
  }
  return name;
}

/** Datenbanken auf demselben Server mit derselben App- und Migrationsrolle können dieselbe Vorlage teilen */
function gruppeFuer(datenbank: Datenbank): string {
  const mig = migrationsUrl(datenbank);
  const app = new URL(datenbank.DATABASE_URL);
  return `${mig.host}|${mig.username}|${app.username}`;
}

function vorbereiten(datenbank: Datenbank, name: string): Promise<void> {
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
      fehler(new Error(`Vorbereiten von ${name} schlug fehl (Code ${code}):\n${ausgabe}`));
    });
  });
}

async function klonen(vorlage: Datenbank, vorlageName: string, ziele: readonly { datenbank: Datenbank; name: string }[]): Promise<number> {
  if (ziele.length === 0) return 0;
  const mig = migrationsUrl(vorlage);
  const app = new URL(vorlage.DATABASE_URL);
  const migRole = decodeURIComponent(mig.username);
  const appRole = decodeURIComponent(app.username);
  const adminUrl = Object.assign(new URL(mig), { pathname: "/postgres" }).toString();
  const admin = testClient(adminUrl, { max: 1, onnotice: () => {} });
  let geklont = 0;
  try {
    for (const { name: zielName } of ziele) {
      if (zielName === vorlageName) continue;
      await createTestDatabase(adminUrl, zielName, { template: vorlageName });
      // CREATE DATABASE … TEMPLATE übernimmt Objekte und Schema-/Tabellenrechte, aber keine Rechte auf Datenbankebene
      // (REVOKE TEMPORARY / GRANT CONNECT aus grantApplicationAccess in src/server/db/roles.ts).
      if (appRole && appRole !== migRole) {
        await admin`revoke temporary on database ${admin(zielName)} from public`;
        await admin`grant connect on database ${admin(zielName)} to ${admin(appRole)}`;
      }
      geklont++;
    }
  } finally {
    await admin.end();
  }
  return geklont;
}

const geprueft = datenbanken.map((datenbank) => ({ datenbank, name: pruefeDatenbank(datenbank) }));
const gruppen = new Map<string, { datenbank: Datenbank; name: string }[]>();
for (const eintrag of geprueft) {
  const schluessel = gruppeFuer(eintrag.datenbank);
  gruppen.set(schluessel, [...(gruppen.get(schluessel) ?? []), eintrag]);
}

let geklont = 0;
for (const [erste, ...rest] of gruppen.values()) {
  if (!erste) continue;
  await vorbereiten(erste.datenbank, erste.name);
  geklont += await klonen(erste.datenbank, erste.name, rest);
}
console.log(
  `${datenbanken.length} Datenbanken zurückgesetzt und migriert (${gruppen.size} ${gruppen.size === 1 ? "Vorlage" : "Vorlagen"}, ${geklont} geklont)`,
);
