/**
 * Bun lädt diese Datei im E2E-Server vorab (`BUN_OPTIONS=--preload`, e2e/start-server.ts) und hebt die Keep-Alive-Frist
 * jeden node:http-Servers an; Wert und Begründung stehen in e2e/keep-alive.ts. Nur der E2E-Server tut das, der
 * App-Betrieb bleibt bei der Voreinstellung. Gehängt wird an `listen`, weil Vite 8 `createServer` als benannten Import
 * nimmt: Ein Ersetzen von `http.createServer` erreicht den Entwicklungsserver nicht.
 */
import http from "node:http";
import { mitLangerKeepAlive } from "./keep-alive.ts";

const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (this: http.Server, ...args: unknown[]) {
  mitLangerKeepAlive(this);
  return (listen as (...weitere: unknown[]) => http.Server).apply(this, args);
} as typeof listen;
