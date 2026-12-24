/**
 * backup-zeit <name> HH:MM: die Uhrzeit des täglichen Backups einer Instanz ändern (#2603, docs/installation-backup.md).
 * Ändert nur BACKUP_TIME in der .env und erstellt nur den Dienst backup neu: App, Datenbank und der gemeinsame Caddy
 * bleiben, wie sie sind. Erst prüfen, dann schreiben, dann neu starten, wie firmen.
 */
import { exklusiv } from "./betriebszustand.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { compose } from "./ausfuehren.ts";
import { envSetzen } from "./env-datei.ts";
import { ersetzen } from "./firmen.ts";
import { instanzen } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { pruefeBackupZeit } from "./pruefen.ts";
import { dienste, lauf } from "./zustand.ts";

export async function backupZeit(k: Kontext, angaben: string[]): Promise<void> {
  const [name, zeit] = angaben;
  if (angaben.length !== 2 || name === undefined || zeit === undefined) abbrechen("Aufruf: bun deploy/instanzen/haben-instanzen.ts backup-zeit <name> HH:MM");
  pruefeBackupZeit(zeit, "backup-zeit");
  const instanz = (await instanzen(k.basis)).find((i) => i.name === name);
  if (!instanz) abbrechen(`Keine Instanz unter der Basis: ${name} (siehe liste); nichts geändert.`);
  return exklusiv(k, [instanz], () => zeitAendern(k, name, instanz.dir, zeit));
}

async function zeitAendern(k: Kontext, name: string, dir: string, zeit: string): Promise<void> {
  const zustand = lauf(await dienste(k, dir), "backup");
  if (zustand === "fehler") abbrechen(`${name}: docker compose meldet einen Fehler (cd ${dir} && docker compose ps); nichts geändert.`);

  const alt = await readFile(join(dir, ".env"), "utf8");
  const neu = envSetzen(alt, "BACKUP_TIME", zeit);
  if (neu !== alt) await ersetzen([{ dir, text: neu }]);
  if (zustand === "gestoppt") {
    k.aus(
      `${name}: BACKUP_TIME=${zeit} steht in der .env und gilt ab dem nächsten Start des Dienstes backup (cd ${dir} && docker compose up -d). Der Dienst läuft nicht, gestartet ist nichts.`,
    );
    return;
  }
  // Ohne Abhängigkeiten: depends_on der Vorlage ließe Compose sonst die Datenbank und über sie die App mit anfassen.
  // Eine unveränderte Zeit erstellt der Befehl nicht neu, er lässt sich also nach einem Abbruch wiederholen
  if ((await compose(k, dir, ["up", "-d", "--no-deps", "backup"], true)).code !== 0)
    abbrechen(
      `${name}: Der Dienst backup ließ sich nicht neu starten (cd ${dir} && docker compose up -d --no-deps backup). BACKUP_TIME steht schon in der .env, die App läuft weiter.`,
    );
  k.aus(`${name}: Das Backup läuft täglich um ${zeit}. Nur der Dienst backup ist neu gestartet, App und Datenbank laufen weiter.`);
}
