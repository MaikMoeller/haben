import { createConnection, createServer, type Server, type Socket } from "node:net";
import type postgres from "postgres";
import { APP_RUNNING_LOCK } from "./db/app-lock.ts";

/** PID der Sitzung, die die Sperre der laufenden App geteilt hält; null, wenn keine sie hält */
export async function appLockPid(database: postgres.Sql): Promise<number | null> {
  const [lock] = await database<{ pid: number }[]>`
    select pid from pg_locks where locktype = 'advisory' and granted and mode = 'ShareLock'
    and database = (select oid from pg_database where datname = current_database())
    and classid = ${Math.floor(APP_RUNNING_LOCK / 2 ** 32)}::oid
    and objid = ${APP_RUNNING_LOCK % 2 ** 32}::oid and objsubid = 1`;
  return lock?.pid ?? null;
}

/** So lange dauert in `slowHandshakeProxy` der Aufbau jeder Verbindung: länger als die zwei Sekunden vor #3429 */
export const HANDSHAKE_DELAY_MS = 2_500;

/**
 * Weiterleitung zu PostgreSQL, bei der der Aufbau jeder Verbindung HANDSHAKE_DELAY_MS dauert, wie unter Last in der CI
 * (#3429): Antworten der Datenbank hält sie bis dahin zurück, danach geht alles ungebremst durch. `onAccept` meldet jede
 * angenommene Verbindung, `sockets` sammelt die Sockets zum Aufräumen.
 */
export function slowHandshakeProxy(database: URL, sockets: Socket[], onAccept: () => void = () => {}): Promise<Server> {
  const server = createServer((client) => {
    onAccept();
    const start = Date.now();
    const upstream = createConnection({ host: database.hostname, port: Number(database.port || 5432) });
    sockets.push(client, upstream);
    client.on("data", (chunk) => upstream.write(chunk));
    upstream.on("data", (chunk) => {
      const wait = start + HANDSHAKE_DELAY_MS - Date.now();
      if (wait > 0) setTimeout(() => client.write(chunk), wait);
      else client.write(chunk);
    });
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.end());
    upstream.on("close", () => client.end());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/**
 * Weiterleitung zu PostgreSQL, die die Abfrage der Sperre der laufenden App nie weitergibt (und nichts danach auf dieser
 * Verbindung), wie ein Netz, das sie verschluckt: Der Erwerb wartet, bis ihn jemand abbricht. Alles andere geht durch;
 * `onDropped` meldet die verschluckte Abfrage.
 */
export function lockQueryDroppingProxy(database: URL, sockets: Socket[], onDropped: () => void): Promise<Server> {
  const server = createServer((client) => {
    const upstream = createConnection({ host: database.hostname, port: Number(database.port || 5432) });
    sockets.push(client, upstream);
    const connection = { dropping: false };
    client.on("data", (chunk: Buffer) => {
      if (!connection.dropping && chunk.includes("pg_advisory_lock_shared")) {
        connection.dropping = true;
        onDropped();
      }
      if (!connection.dropping) upstream.write(chunk);
    });
    upstream.on("data", (chunk) => client.write(chunk));
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.end());
    upstream.on("close", () => client.end());
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** DATABASE_URL über die Weiterleitung `proxy` statt direkt zu `databaseUrl` */
export function viaProxy(databaseUrl: string, proxy: Server): string {
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Weiterleitung ohne Port");
  return Object.assign(new URL(databaseUrl), { hostname: "127.0.0.1", port: String(address.port) }).toString();
}
