import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { databaseName, withDatabase } from "./test-db-url.ts";

/*
 * Testdatenbanken gehören einem Lauf von Vitest oder Playwright: Jede trägt dessen Kennung als Kommentar
 * (`comment on database`), und der Lauf hält bis zu seinem Ende eine geteilte Advisory-Sperre auf die Kennung. Am Ende
 * löscht er, was seine Kennung trägt. Endet er ohne Aufräumen, gibt der Server die Sperre mit der Verbindung frei, und der
 * nächste Lauf löscht die Reste. Das gilt auch zwischen Containern und Rechnern, wo eine Prozessnummer nichts aussagt.
 * Datenbanken ohne Kommentar, etwa die aus TEST_DATABASE_URL, löscht hier niemand.
 *
 * Advisory-Sperren gelten je Datenbank, deshalb laufen alle über die Datenbank `postgres`.
 * https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS
 */
const RUN_ENV = "HABEN_TEST_LAUF";
const MARK = "haben-testlauf:";
/** Erster Schlüssel der Sperren auf einen Lauf und auf einen Datenbanknamen; der zweite ist der Hash */
const RUN_LOCK = 0x686c61;
const NAME_LOCK = 0x686e61;

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
const markOf = (run: string | undefined) => (run ? `${MARK}${run}` : null);
const adminUrl = (url: string) => withDatabase(url, "postgres");

/**
 * Führt `work` auf einer einzigen Verbindung aus. Bricht sie ab, scheitert der nächste Befehl: Auf einer neuen, wie sie der
 * Pool sonst öffnet, gälten die Sperren von vorher nicht mehr.
 */
async function withAdmin<T>(url: string, work: (admin: postgres.ReservedSql) => Promise<T>): Promise<T> {
  const pool = postgres(adminUrl(url), { max: 1, onnotice: () => {} });
  try {
    const admin = await pool.reserve();
    return await work(admin);
  } finally {
    await pool.end({ timeout: 0 });
  }
}

/** Aufräumen darf einen Testlauf nicht rot machen: Was liegen bleibt, löscht der nächste Lauf */
async function warnOnError(what: string, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.warn(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Kennung des laufenden Laufs; Kindprozesse erben sie. Ohne sie (HABEN_TEST_DB_BEHALTEN) bleiben Datenbanken ungekennzeichnet stehen */
export const currentRun = (): string | undefined => process.env[RUN_ENV] || undefined;

/** Vergibt die Kennung, falls noch keine geerbt ist und Datenbanken nicht stehen bleiben sollen */
export function ensureRun(): string | undefined {
  if (process.env.HABEN_TEST_DB_BEHALTEN !== "1") process.env[RUN_ENV] ||= randomUUID();
  return currentRun();
}

/** Kommentar einer Datenbank: undefined, wenn es sie nicht gibt, null ohne Kommentar */
async function readMark(admin: postgres.ReservedSql, name: string): Promise<string | null | undefined> {
  const [row] = await admin<{ mark: string | null }[]>`select shobj_description(oid, 'pg_database') as mark from pg_database where datname = ${name}`;
  return row?.mark;
}

/** Ob die Datenbank hinter `url` diesem Lauf gehört; mit HABEN_TEST_DB_BEHALTEN gehört jede ungekennzeichnete dazu */
export const ownsDatabase = (url: string): Promise<boolean> =>
  withAdmin(url, async (admin) => (await readMark(admin, databaseName(url))) === markOf(currentRun()));

/** Ob es die Datenbank hinter `url` gibt, ohne dass ein Testlauf sie angelegt hat */
export const isForeignDatabase = (url: string): Promise<boolean> =>
  withAdmin(url, async (admin) => {
    const mark = await readMark(admin, databaseName(url));
    return mark !== undefined && !mark?.startsWith(MARK);
  });

/** Ob noch ein Prozess die Sperre des Laufs hält; fragt nur ab, damit gleichzeitige Prüfungen einander nicht täuschen */
async function isActive(admin: postgres.ReservedSql, run: string): Promise<boolean> {
  const rows = await admin`select 1 from pg_locks where locktype = 'advisory' and mode = 'ShareLock' and granted
    and database = (select oid from pg_database where datname = current_database())
    and classid = ${RUN_LOCK}::oid and objid = (hashtext(${run})::bigint & 4294967295)::oid`;
  return rows.length > 0;
}

/** Lehnt Namen ab, die Postgres kürzen würde (aus `<name>_vorlage` würde `<name>`), und solche eines anderen laufenden Laufs */
async function checkName(admin: postgres.ReservedSql, name: string): Promise<void> {
  if (Buffer.byteLength(name) > 63) throw new Error(`Name der Testdatenbank zu lang (höchstens 63 Byte): ${name}`);
  const run = (await readMark(admin, name))?.split(MARK)[1];
  if (run && run !== currentRun() && (await isActive(admin, run)))
    throw new Error(`Die Testdatenbank ${name} gehört einem Testlauf, der noch läuft. Nimm einen anderen Namen in TEST_DATABASE_URL oder E2E_DATABASE_URL.`);
}

/** `template` kopieren. Verbindungen dorthin trennt es vorher; ein laufender Server baut sie neu auf, deshalb mehrere Versuche */
async function copyDatabase(admin: postgres.ReservedSql, template: string, name: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    await admin`select pg_terminate_backend(pid) from pg_stat_activity where datname = ${template} and pid <> pg_backend_pid()`;
    try {
      await admin`create database ${admin(name)} template ${admin(template)}`;
      return;
    } catch (error) {
      // 55006 object_in_use: Eine Verbindung kam zwischen Trennen und Kopieren wieder
      if ((error as { code?: string }).code !== "55006" || attempt === 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

/**
 * Legt `name` auf dem Server von `url` neu an, leer oder als Kopie von `template`, und kennzeichnet sie mit dem Lauf; mit
 * `run: null` bleibt sie ungekennzeichnet. Die Sperre auf den Namen hält das Aufräumen eines anderen Laufs davon ab, die
 * neue Datenbank für den Rest eines abgebrochenen mit demselben Namen zu halten.
 */
export function createTestDatabase(
  url: string,
  name: string,
  { template, owner, run = currentRun() }: { template?: string; owner?: string; run?: string | null } = {},
): Promise<void> {
  return withAdmin(url, async (admin) => {
    await admin`select pg_advisory_lock(${NAME_LOCK}, hashtext(${name}))`;
    await checkName(admin, name);
    await admin`drop database if exists ${admin(name)} with (force)`;
    if (template) await copyDatabase(admin, template, name);
    else await admin`create database ${admin(name)}`;
    if (owner) await admin`alter database ${admin(name)} owner to ${admin(owner)}`;
    // Der Kommentar nimmt keine Parameter
    if (run) await admin.unsafe(`comment on database ${quote(name)} is '${MARK}${run.replace(/'/g, "''")}'`);
  });
}

/** Löscht alle Datenbanken mit `mark`; ohne `force` bleiben die mit Verbindungen stehen */
async function dropMarked(admin: postgres.ReservedSql, mark: string, force: boolean): Promise<void> {
  const databases = await admin<{ name: string }[]>`select datname as name from pg_database d
    where shobj_description(oid, 'pg_database') = ${mark}
      and (${force} or not exists (select 1 from pg_stat_activity a where a.datid = d.oid and a.backend_type = 'client backend'))`;
  for (const { name } of databases) {
    await admin`select pg_advisory_lock(${NAME_LOCK}, hashtext(${name}))`;
    try {
      // Ein neuer Lauf kann den Namen seit der Abfrage übernommen haben
      if ((await readMark(admin, name)) !== mark) continue;
      await warnOnError(`Testdatenbank ${name} nicht gelöscht`, () => admin.unsafe(`drop database if exists ${quote(name)}${force ? " with (force)" : ""}`));
    } finally {
      await admin`select pg_advisory_unlock(${NAME_LOCK}, hashtext(${name}))`;
    }
  }
}

/** Löscht die Datenbanken des Laufs `run`, auch wenn noch ein Server mit ihnen verbunden ist */
export const dropRun = (url: string, run: string): Promise<void> =>
  warnOnError("Testdatenbanken nicht aufgeräumt", () => withAdmin(url, (admin) => dropMarked(admin, `${MARK}${run}`, true)));

/** So lange bekommt ein Lauf, dessen Verbindung abbrach, um seine Sperre neu zu holen, bevor er als abgebrochen gilt */
const GRACE_MS = 2_000;
/** Abstand der Versuche, die Sperre neu zu holen; muss deutlich unter GRACE_MS liegen */
const RETRY_MS = 200;

/** Löscht die Datenbanken abgebrochener Läufe, deren Sperre niemand mehr hält */
export const dropAbandonedRuns = (url: string): Promise<void> =>
  warnOnError("Testdatenbanken abgebrochener Läufe nicht aufgeräumt", () =>
    withAdmin(url, async (admin) => {
      const marks = await admin<{ mark: string }[]>`select distinct shobj_description(oid, 'pg_database') as mark from pg_database
        where starts_with(shobj_description(oid, 'pg_database'), ${MARK})`;
      const inactive: string[] = [];
      for (const { mark } of marks) if (!(await isActive(admin, mark.slice(MARK.length)))) inactive.push(mark);
      if (inactive.length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, GRACE_MS));
      for (const mark of inactive) {
        const run = mark.slice(MARK.length);
        const [lock] = await admin<{ free: boolean }[]>`select pg_try_advisory_lock(${RUN_LOCK}, hashtext(${run})) as free`;
        if (!lock?.free) continue;
        try {
          await dropMarked(admin, mark, false);
        } finally {
          await admin`select pg_advisory_unlock(${RUN_LOCK}, hashtext(${run}))`;
        }
      }
    }),
  );

/** Hält die Sperre des Laufs `run`, bis die zurückgegebene Funktion sie freigibt. Mehrere Prozesse eines Laufs können sie halten */
export async function holdRun(url: string, run: string): Promise<() => Promise<void>> {
  let held = false;
  const lock = () => sql`select pg_advisory_lock_shared(${RUN_LOCK}, hashtext(${run}))`;
  // Bricht die Verbindung ab (Neustart des Servers), gälte der Lauf als abgebrochen: gleich wieder sperren
  const lockAgain = async () => {
    if (!held) return;
    held = false;
    for (;;) {
      try {
        await lock();
        held = true;
        return;
      } catch {
        if (released) return;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS).unref());
      }
    }
  };
  let released = false;
  // Ohne max_lifetime: null beendet der Treiber die Verbindung nach 30 bis 60 Minuten, und mit ihr die Sperre
  // Ohne backoff wartet er nach jedem Fehlversuch länger, bis zu 20 Sekunden, und damit länger als GRACE_MS
  const sql = postgres(adminUrl(url), {
    max: 1,
    max_lifetime: null,
    idle_timeout: 0,
    backoff: RETRY_MS / 1000,
    onnotice: () => {},
    onclose: () => void lockAgain(),
  });
  const release = async () => {
    released = true;
    held = false;
    await sql.end();
  };
  try {
    await lock();
    held = true;
  } catch (error) {
    await release();
    throw error;
  }
  return release;
}

/**
 * Beginnt einen Lauf und räumt die Reste abgebrochener auf; die Rückgabe beendet ihn und löscht seine Datenbanken. Ist die
 * Kennung geerbt (ein Teil aus scripts/ci/test-teil.ts, `setup` in einem Test), gehören sie dem äußeren Lauf und bleiben.
 */
export async function startRun(url: string): Promise<() => Promise<void>> {
  const inherited = currentRun();
  const run = ensureRun();
  if (!run) return async () => {};
  const release = await holdRun(url, run).catch((error) => {
    if (!inherited) delete process.env[RUN_ENV];
    throw error;
  });
  if (inherited) return release;
  await dropAbandonedRuns(url);
  return async () => {
    delete process.env[RUN_ENV];
    await dropRun(url, run);
    await release();
  };
}
