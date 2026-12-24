import { existsSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { definePlugin } from "nitro";
import { kalenderjahr } from "@haben/core";
import { env } from "../env.ts";
import { backupArchive } from "../modules/archiv/index.ts";
import { appRunningLockHeld } from "../sso-mode.ts";
import { today } from "../today.ts";

/**
 * Nur der Backup-Dienst bekommt das Volume (lesend). Kein TCP-Port und keine Route des Webservers.
 * Der private Unterordner schützt auch das Zeitfenster zwischen listen und der ersten Anfrage.
 */
export function startBackupExport(dir = "/run/haben-export") {
  if (env().STORAGE_ENCRYPTION_KEY || !existsSync(dir)) return;
  const privat = join(dir, "privat");
  mkdirSync(privat, { mode: 0o700, recursive: true });
  const stat = lstatSync(privat);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error("Kein privater Ordner für den Backup-Export.");
  const socket = join(privat, "export.sock");
  // Nach einem harten Stop kann der Socket zurückbleiben. Keine fremden Dateien ersetzen.
  const bisher = lstatSync(socket, { throwIfNoEntry: false });
  if (bisher) {
    if (!bisher.isSocket()) throw new Error("Export-Socket belegt.");
    unlinkSync(socket);
  }
  const server = createServer(async (req, res) => {
    const now = new Date();
    const year = kalenderjahr(today(now));
    if (req.method !== "GET" || (req.url !== `/${year}` && req.url !== `/${year - 1}`)) {
      res.writeHead(404).end();
      return;
    }
    if (!(await appRunningLockHeld())) {
      res.writeHead(503).end();
      return;
    }
    res.setHeader("Content-Type", "application/zip");
    try {
      await pipeline(backupArchive(Number(req.url.slice(1)), now), res);
    } catch {
      // Keine Belegnamen, Buchungstexte oder Datenbankfehler ins Log oder in den Backup-Status.
      console.warn("Jahresarchiv für das Backup abgebrochen.");
      res.destroy();
    }
  });
  server.on("error", () => console.warn("Backup-Export nicht erreichbar. Volume /run/haben-export prüfen."));
  server.listen(socket);
  return server;
}

// Der App-Start darf weder vom zusätzlichen Volume noch vom Export abhängen.
export default definePlugin((app) => {
  try {
    const server = startBackupExport();
    if (server)
      app.hooks.hook("close", () => {
        server.close();
        server.closeAllConnections();
      });
  } catch {
    console.warn("Backup-Export nicht verfügbar. Nur mit Backup-Dienst nötig: Volume /run/haben-export aus der aktuellen Vorlage einhängen und Rechte prüfen.");
  }
});
