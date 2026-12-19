import { and, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import postgres from "postgres";
import { APP_RUNNING_LOCK } from "./db/app-lock.ts";
import { db, schema, type Db } from "./db/index.ts";
import { env } from "./env.ts";
import { keepAcrossReloads } from "./hot-reload.ts";
import { ssoOnly } from "./sso-policy.ts";

/*
 * Moduswechsel beim Start: Sitzungen der anderen Betriebsart entwerten und für den Standardmodus einen verwendbaren
 * lokalen Inhaber verlangen. Gespeicherte lokale Zugangsdaten bleiben in beiden Richtungen unangetastet.
 */

export const LOCAL_OWNER_MISSING =
  "Standardmodus (OIDC_ONLY=false) ohne verwendbaren lokalen Inhaber: Es gibt Konten, aber keinen ungesperrten Inhaber mit Passwort oder Passkey. " +
  "Bitte OIDC_ONLY=true lassen oder den lokalen Inhaber wiederherstellen; Haben erzeugt keine Zugangsdaten.";

/** Ob es im Standardmodus jemanden gibt, der sich lokal als Inhaber anmelden kann; eine leere Instanz braucht niemanden */
export async function localOwnerUsable(q: Db = db): Promise<boolean> {
  const [anyUser] = await q.select({ id: schema.user.id }).from(schema.user).limit(1);
  if (!anyUser) return true;
  const [owner] = await q
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(
      and(
        eq(schema.user.role, "inhaber"),
        isNull(schema.user.lockedAt),
        or(
          sql`exists (select 1 from ${schema.account} where ${schema.account.userId} = ${schema.user.id} and ${schema.account.providerId} = 'credential' and ${schema.account.password} is not null)`,
          sql`exists (select 1 from ${schema.passkey} where ${schema.passkey.userId} = ${schema.user.id})`,
        ),
      ),
    )
    .limit(1);
  return !!owner;
}

/** Löscht alle Sitzungen, die in der laufenden Betriebsart nicht gelten; sie würden ohnehin abgewiesen */
export async function discardForeignSessions(q: Db = db): Promise<void> {
  const foreign = ssoOnly()
    ? or(isNull(schema.session.oidcIssuer), sql`${schema.session.oidcIssuer} <> ${env().OIDC_ISSUER!}`, isNull(schema.session.ssoRole))
    : isNotNull(schema.session.oidcIssuer);
  await q.delete(schema.session).where(foreign);
}

/** Problem, das den Start verhindert, oder null. Einmal je Prozess geprüft. */
export async function checkModeOnStartup(q: Db = db): Promise<string | null> {
  if (!ssoOnly() && !(await localOwnerUsable(q))) return LOCAL_OWNER_MISSING;
  await discardForeignSessions(q);
  return null;
}

let startupCheck: Promise<string | null> | undefined;

/** Für jede Auth-Anfrage: das Ergebnis der Startprüfung, ohne sie zu wiederholen (je Bundle einmal) */
export function modeStartupProblem(): Promise<string | null> {
  startupCheck ??= checkModeOnStartup().catch((error: unknown) => {
    startupCheck = undefined;
    throw error;
  });
  return startupCheck;
}

/** Die Sperre der laufenden App, wie `holdAppRunningLock` sie herausgibt */
export type AppRunningLock = {
  /** Erfüllt, sobald die App die Sperre hält; abgelehnt, wenn der erste Erwerb scheitert oder die Freigabe ihm zuvorkommt */
  held: Promise<void>;
  /** Beendet die Versuche und gibt die Sperre frei; einen noch laufenden Erwerb bricht sie sofort ab */
  release: () => Promise<void>;
};

/**
 * Die angeforderte Sperre und, bis zu ihrem Erwerb, das erste SIGTERM oder SIGINT; im Dev-Server dieselben für alle
 * Läufe des Plugins, die das Neuladen auslöst (#2291)
 */
const appLock: { current?: AppRunningLock; signal?: Promise<never> } = keepAcrossReloads(import.meta.hot, "appRunningLock", () => ({}));

/**
 * Hält den geteilten Sitzungslock auch nach einem Verbindungsabbruch bis zur Freigabe. Einmal je Bundle: Bis zur Freigabe
 * oder bis der erste Erwerb scheitert, gibt jeder weitere Aufruf dieselbe Sperre zurück.
 */
export function holdAppRunningLock(): AppRunningLock {
  if (appLock.current) return appLock.current;
  const started = startAppRunningLock();
  const signal = shutdownSignal();
  const forget = () => {
    signal.stopListening();
    if (appLock.current !== lock) return;
    appLock.current = undefined;
    appLock.signal = undefined;
  };
  const lock: AppRunningLock = {
    held: started.held,
    release: () => {
      forget();
      return started.release();
    },
  };
  started.held.then(signal.stopListening, forget);
  appLock.current = lock;
  appLock.signal = signal.received;
  return lock;
}

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/**
 * Abgelehnt beim ersten SIGTERM oder SIGINT, bis `stopListening`. srvx wartet beim Herunterfahren bis zu 5 Sekunden auf
 * laufende Anfragen; erst danach ruft Nitro die close-Hooks (`setupCloseHooks`, Nitro 3.0.260903-beta), deren letzter den
 * Erwerb abbricht. Anfragen, die noch auf die Sperre warten, sollen das Herunterfahren nicht so lange aufhalten (#3433).
 */
function shutdownSignal(): { received: Promise<never>; stopListening: () => void } {
  const settle: { reject?: (error: Error) => void } = {};
  const received = new Promise<never>((_, reject) => (settle.reject = reject));
  received.catch(() => {});
  const stopListening = () => {
    for (const name of SHUTDOWN_SIGNALS) process.off(name, onSignal);
  };
  function onSignal(name: NodeJS.Signals) {
    settle.reject?.(new Error(`${name} vor dem Erwerb der App-Sperre`));
    // Hört sonst niemand (srvx meldet sich mit CI oder TEST nicht an), beendet das Signal den Prozess wie ohne diesen Zuhörer
    if (process.listenerCount(name) > 1) return;
    stopListening();
    process.kill(process.pid, name);
  }
  for (const name of SHUTDOWN_SIGNALS) process.on(name, onSignal);
  return { received, stopListening };
}

/**
 * Für jede Anfrage (app-lock-middleware.ts): true, sobald die App die Sperre hält; false, wenn keine angefordert ist,
 * der erste Erwerb scheiterte, die Freigabe oder SIGTERM oder SIGINT ihm zuvorkam (#3433). Nach einem Abbruch der
 * Verbindung bleibt es true.
 */
export async function appRunningLockHeld(): Promise<boolean> {
  const { current, signal } = appLock;
  if (!current) return false;
  try {
    // Ist die Sperre schon erworben, gewinnt held auch gegen ein späteres Signal: Es steht zuerst in der Liste
    await Promise.race([current.held, signal]);
    return true;
  } catch {
    return false;
  }
}

function startAppRunningLock(): AppRunningLock {
  let stopped = false;
  let started = false;
  let reserved: Awaited<ReturnType<postgres.Sql["reserve"]>> | undefined;
  // let: die Abfrage, die gerade auf die Sperre wartet (hält ein Befehl sie exklusiv, bis zum Ende seiner Transaktion),
  // damit die Freigabe sie abbrechen kann
  let waiting: postgres.PendingQuery<postgres.Row[]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let recovering: Promise<void> | undefined;
  const client = postgres(env().DATABASE_URL, {
    max: 1,
    idle_timeout: 0,
    // Gilt je Versuch für Verbindung und Anmeldung (postgres.js 4.1.1 src/startup.js, attempt). Unter Last dauerte das
    // länger als zwei Sekunden: Der erste Erwerb, der zur Startprüfung gehört, scheiterte, und der Server beendete sich,
    // nach einem Abbruch scheiterte jeder weitere Versuch (#3429). Nicht länger als die Frist von end({ timeout: 5 }):
    // Ein Socket, dessen TCP-Verbindung noch nicht steht, ist src/pool.js (destroy) unbekannt, und erst diese Grenze
    // beendet den Versuch; bis dahin lebt der Prozess nach SIGTERM weiter.
    connect_timeout: 5,
    backoff: 1,
    onclose() {
      if (!started || stopped) return;
      reserved?.release();
      reserved = undefined;
      console.warn("Verbindung der App-Sperre unterbrochen. Die Sperre wird erneut angefordert.");
      retry();
    },
  });

  async function acquire() {
    const connection = await client.reserve();
    try {
      if (stopped) return;
      // Sitzungslocks enden mit der Verbindung; eine neue Reservierung stellt sie nicht selbst wieder her.
      // https://www.postgresql.org/docs/18/explicit-locking.html#ADVISORY-LOCKS
      waiting = connection`select pg_advisory_lock_shared(${APP_RUNNING_LOCK})`;
      await waiting;
      if (!stopped) reserved = connection;
    } finally {
      waiting = undefined;
      if (reserved !== connection) connection.release();
    }
  }

  function retry() {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (stopped || recovering) return;
      recovering = acquire()
        .catch(() => {
          if (!stopped) console.warn("App-Sperre noch nicht erreichbar. Ein weiterer Versuch folgt.");
        })
        .finally(() => {
          recovering = undefined;
          if (!stopped && !reserved) retry();
        });
    }, 1_000);
  }

  // Der erste Erwerb bleibt Teil der Startprüfung; nur ein späterer Verlust wird im Hintergrund behoben.
  const held = acquire().then(
    () => {
      // Kam die Freigabe dazwischen, hat acquire die Verbindung schon zurückgegeben
      if (stopped) throw new Error("Die App-Sperre wurde vor ihrem Erwerb freigegeben.");
      started = true;
    },
    async (error: unknown) => {
      stopped = true;
      await client.end({ timeout: 5 });
      throw error;
    },
  );
  // Abnehmer sehen die Ablehnung weiterhin; ohne einen wäre sie unbehandelt
  held.catch(() => {});
  // Ein zweiter Aufruf schadet nicht: end() gibt dasselbe Versprechen zurück
  async function release() {
    stopped = true;
    clearTimeout(timer);
    reserved?.release();
    reserved = undefined;
    // Wartet der Erwerb auf einen Befehl, endet er erst mit dessen Transaktion. Ein geschlossener Socket fällt der
    // wartenden Sitzung nicht auf, sie bliebe so lange in der Warteschlange der Sperre (`client_connection_check_interval`,
    // Standard 0: https://www.postgresql.org/docs/current/runtime-config-connection.html): deshalb die Abfrage abbrechen.
    // Auf ihre Antwort nicht warten: Ist sie noch unterwegs, kam der Abbruch vor ihr an, und sie wartete bis zum Ende des
    // Befehls.
    const pending = waiting;
    await pending?.cancel().catch(() => {});
    await client.end({ timeout: pending ? 0 : 5 });
    await held.catch(() => {});
    await recovering;
  }
  return { held, release };
}
