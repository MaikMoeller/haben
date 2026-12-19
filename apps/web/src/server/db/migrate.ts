import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import { recordAppVersion } from "./app-version.ts";
import { MIGRATION_LOCK } from "./app-lock.ts";
import { readHealth } from "./health.ts";
import { checkApplicationConnection, grantApplicationAccess, readDatabaseAccess } from "./roles.ts";
import { routeConsoleThroughLogger } from "../log.ts";
import { MIGRATIONS_DATEI_VARIABLEN, secretsAusDateien } from "../secret-dateien.ts";

// Läuft im Container vor dem Server (deploy/entrypoint.sh): Stufe, Format und Filter wie im Server
routeConsoleThroughLogger({ component: "migration" });

secretsAusDateien({ namen: MIGRATIONS_DATEI_VARIABLEN });
const applicationUrl = process.env.DATABASE_URL;
if (!applicationUrl) throw new Error("DATABASE_URL fehlt (oder DATABASE_URL_FILE)");

// Hinweise von PostgreSQL als Meldung mit Feldern; postgres.js schriebe sonst das ganze Objekt samt Quelldatei des Servers
const onnotice = ({ message, severity, code }: postgres.Notice) => console[severity === "WARNING" ? "warn" : "info"](message, { severity, code });

// Zwei gleichzeitig startende Container migrieren nacheinander statt gegeneinander.
async function anwenden(appUrl: string) {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL || appUrl;
  // Eine Verbindung: die Sperre gilt für die Sitzung, in der auch migriert wird.
  const client = postgres(migrationUrl, { max: 1, onnotice });
  const application = process.env.MIGRATION_DATABASE_URL ? postgres(appUrl, { max: 1, onnotice }) : null;
  try {
    await client`select pg_advisory_lock(${MIGRATION_LOCK})`;
    const app = application ? await checkApplicationConnection(client, application, MIGRATION_LOCK) : null;
    await migrate(drizzle(client), {
      migrationsFolder: fileURLToPath(new URL("../../../drizzle", import.meta.url)),
    });
    if (app) await grantApplicationAccess(client, app);
    await recordAppVersion(client);
    await client`select pg_advisory_unlock(${MIGRATION_LOCK})`;
  } finally {
    await Promise.all([client.end(), application?.end()]);
  }
  console.log("Migrationen angewendet");
}

/**
 * HABEN_MIGRATION=extern: Ein eigener Dienst hat vorher migriert (haben-entrypoint migrate). Ohne Eigentümerverbindung
 * prüft die App beim Start, was sonst die Migration prüft: eine eingeschränkte eigene Anmeldung und den Stand des
 * Schemas. Nach einem Neustart des Hosts startet nur die App, nicht der Dienst migrate.
 */
async function externPruefen(appUrl: string) {
  if (process.env.MIGRATION_DATABASE_URL) throw new Error("Mit HABEN_MIGRATION=extern gehört MIGRATION_DATABASE_URL nur in den Dienst migrate.");
  const application = postgres(appUrl, { max: 1, onnotice });
  try {
    const access = await readDatabaseAccess(application);
    if (!access.restricted) throw new Error(`Die App-Anmeldung ist nicht eingeschränkt: ${access.problems.join(" ")}`);
    const stand = await readHealth(application, AbortSignal.timeout(10_000));
    if (stand === "migrations")
      throw new Error("Die Datenbank ist nicht auf dem Stand dieses Images: Erst muss der Dienst migrate mit demselben Image laufen.");
    if (stand !== "pass") throw new Error("Die Datenbank ist nicht erreichbar.");
  } finally {
    await application.end();
  }
  console.log("Migration extern: App-Anmeldung und Stand der Datenbank geprüft");
}

const modus = process.env.HABEN_MIGRATION;
if (modus && modus !== "extern") throw new Error(`HABEN_MIGRATION hat einen unbekannten Wert (${modus}); erlaubt ist nur „extern“ oder leer.`);
await (modus === "extern" ? externPruefen(applicationUrl) : anwenden(applicationUrl));
