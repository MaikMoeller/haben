/**
 * Leerlaufzeit einer Keep-Alive-Verbindung im E2E-Server. Buns node:http schließt ruhende Verbindungen sonst nach
 * 5 s (`keep-alive: timeout=5`); Playwrights APIRequestContext hält die Verbindung aber in seinem Agent und verwirft
 * eine inzwischen vom Server geschlossene nicht. Die nächste Anfrage nach mehr als 5 s Leerlauf bricht deshalb mit
 * `read ECONNRESET` ab. Die Frist ist länger als die Testzeit (120 s), damit kein Testlauf an ihr scheitert.
 */
export const KEEP_ALIVE_TIMEOUT_MS = 600_000;

/** Hebt die Keep-Alive-Frist eines node:http-Servers an; der Preload (e2e/keep-alive-preload.ts) ruft es vor `listen` */
export function mitLangerKeepAlive<S extends { keepAliveTimeout: number }>(server: S): S {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  return server;
}
