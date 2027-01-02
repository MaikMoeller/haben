import { testClient } from "./test-db-client.ts";
import { databaseName, withDatabase } from "./test-db-url.ts";

/**
 * So lange darf in der Datenbank nichts passieren, bis der Nachlauf als beendet gilt. Zwischen zwei Abfragen arbeitet ein Test
 * auch ohne sie, etwa mit Typst: Ein Auftrag dauert dort höchstens fünf Sekunden (RENDER_TIMEOUT_MS in packages/dokumente).
 */
const QUIET_SECONDS = 5;
/** Danach geht der Lauf trotzdem weiter: Ein Test in einer Endlosschleife hielte ihn sonst für immer an */
const MAX_SECONDS = 30;
const POLL_SECONDS = 0.2;

/** Ob Vitest den Test oder einen seiner Hooks wegen des Zeitlimits aufgegeben hat (Meldung: `makeTimeoutError` in Vitest) */
export const timedOut = (errors: readonly { message: string }[] | undefined): boolean =>
  errors?.some(({ message }) => /^(?:Test|Hook) timed out in /.test(message)) ?? false;

/**
 * Wartet, bis in der Datenbank hinter `url` fünf Sekunden lang nichts mehr passiert; false, wenn sie nach einer halben
 * Minute noch arbeitet. Pausen und Dauer kommen von Postgres, weil `vi.useFakeTimers` die Uhr des Prozesses anhalten kann.
 */
export async function waitUntilIdle(url: string, { quiet = QUIET_SECONDS, max = MAX_SECONDS } = {}): Promise<boolean> {
  const admin = testClient(withDatabase(url, "postgres"), { max: 1 });
  const name = databaseName(url);
  try {
    let quietPolls = 0;
    for (let poll = 0; poll * POLL_SECONDS < max; poll++) {
      await admin`select pg_sleep(${POLL_SECONDS})`;
      // state_change zeigt auch eine Abfrage, die zwischen zwei Blicken begann und endete. Angelegt und geklont wird die
      // Datenbank über eine Verbindung zu `postgres` (test-db-lauf.ts), dort steht ihr Name nur in der Abfrage
      const busy = await admin`select 1 from pg_stat_activity
        where backend_type = 'client backend' and pid <> pg_backend_pid()
          and (datname = ${name} or position(${`"${name}"`} in query) > 0)
          and (state <> 'idle' or state_change > clock_timestamp() - make_interval(secs => ${POLL_SECONDS * 2})) limit 1`;
      quietPolls = busy.length > 0 ? 0 : quietPolls + 1;
      if (quietPolls * POLL_SECONDS >= quiet) return true;
    }
    return false;
  } finally {
    await admin.end();
  }
}
