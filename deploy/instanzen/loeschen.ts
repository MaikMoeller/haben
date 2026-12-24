import { existsSync } from "node:fs";
import { readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { compose, docker } from "./ausfuehren.ts";
import { proxyEntfernen } from "./entfernen.ts";
import type { Instanz } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { netzFuer, proxyDir } from "./proxy.ts";
import { einzelneInstanz, konfiguration, NACHWEIS } from "./sperren.ts";
import { exportPruefen } from "./vollexport.ts";

const DATEIEN = new Set(["compose.yml", "compose.override.yml", ".env", NACHWEIS]);
const DATEN = ["db", "belege", "backup-export", "eric", "eric-log", "caddy"];

/** down -v würde auch das lokale restic-Repository löschen. Nur eigene, bekannte Volumes einzeln entfernen. */
async function datenVolumes(k: Kontext, i: Instanz): Promise<string[]> {
  const projekt = `haben-${i.name}`;
  const config = await konfiguration(k, i);
  const backup = config.services.backup;
  const ziel = backup?.environment?.RESTIC_REPOSITORY;
  const mount = backup?.volumes?.find((v) => v.target === "/backups");
  if (config.name !== projekt || mount?.source !== "backups" || mount.type !== "volume" || config.volumes?.backups?.name !== `${projekt}_backups`)
    abbrechen(`${i.name}: Das Backup-Volume entspricht nicht der Vorlage. Prüfe die Instanz von Hand.`);
  if (!ziel || !(ziel === "/backups" || /^(s3|sftp|rest|rclone|b2|azure|gs|swift):/.test(ziel)))
    abbrechen(`${i.name}: Das Backup-Ziel ist nicht eindeutig getrennt. Prüfe die Instanz von Hand.`);
  const volumes = await docker(k, ["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${projekt}`]);
  if (volumes.code !== 0) abbrechen(`${i.name}: Docker konnte die Volumes der Instanz nicht ermitteln.`);
  const eigene = new Set(volumes.stdout.split("\n"));
  const daten = DATEN.flatMap((name) => {
    const volume = config.volumes?.[name];
    if (!volume || volume.external || volume.name !== `${projekt}_${name}` || !eigene.has(volume.name)) return [];
    return [volume.name];
  });
  if (!["db", "belege"].every((name) => daten.includes(`${projekt}_${name}`)))
    abbrechen(`${i.name}: Keine eindeutige Zuordnung der Datenbank oder der Belege zu dieser Instanz.`);
  return daten;
}

export async function loeschen(k: Kontext, namen: string[], bestaetigt: boolean): Promise<void> {
  const [name] = namen;
  if (!bestaetigt || namen.length !== 1 || !name) abbrechen("Aufruf: loeschen <name> --ja. Nur nach einem geprüften Vollexport.");
  const i = await einzelneInstanz(k, name);
  const dateien = await readdir(i.dir, { withFileTypes: true });
  if (dateien.some((d) => !d.isFile() || !DATEIEN.has(d.name)))
    abbrechen(`${name}: Weitere Dateien oder Verzeichnisse in ${i.dir}. Sichere sie zuerst an einem anderen Ort.`);
  await exportPruefen(k, i);
  const volumes = await datenVolumes(k, i);
  if ((await compose(k, i.dir, ["down"], true)).code !== 0) abbrechen(`${name}: Container ließen sich nicht entfernen. Volumes und Verzeichnis bleiben.`);
  if ((await docker(k, ["volume", "rm", ...volumes])).code !== 0)
    abbrechen(`${name}: Nicht alle Datenvolumes entfernt. Prüfe docker volume ls. Das Verzeichnis bleibt.`);
  // Kein rekursives Löschen: Auch währenddessen hinzugekommene Dateien bleiben erhalten.
  for (const datei of dateien) await rm(join(i.dir, datei.name));
  await rmdir(i.dir);
  k.aus(`${name}: Instanz gelöscht. Export und Backup-Repository bleiben erhalten.`);
  const eintrag = join(proxyDir(k), "sites", `${name}.caddy`);
  if (existsSync(eintrag))
    return proxyEntfernen(k, name).catch((error: Error) => {
      // proxyEntfernen meldet „nichts geändert“, die Instanz ist hier aber schon weg.
      const grund = error.message.replace("; nichts geändert", "");
      const nachholen = existsSync(eintrag) ? `\nDanach: entfernen ${name}.` : "";
      abbrechen(`${name}: Die Instanz ist gelöscht, der gemeinsame Caddy noch nicht aufgeräumt. ${grund}${nachholen}`);
    });
  k.aus(`Kein Eintrag im gemeinsamen Caddy. Entferne den Block und das Netz ${netzFuer(name)} aus deinem eigenen Proxy.`);
}
