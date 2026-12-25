import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { testDatabaseUrl } from "../../apps/web/src/server/test-db.ts";

/*
 * Test-Restore (pruefen) gegen die Testdatenbank, ohne restic: ein Stand mit Dump wie ihn das Backup-Image bereitstellt
 * und ein Ordner je Snapshot, aus dem Ersatzprogramme für restic und backup-datei lesen.
 */

/** Der Snapshot, den der Test-Restore prüft */
export const GEPRUEFT = "a1b2c3d4";
/** Ordner des Stands im Snapshot: BACKUP_STATE aus dem Containerfile und darin stand (Backup-Image, gemeinsam.sh) */
const STAND_IM_SNAPSHOT = "/var/lib/haben-backup/stand";

const ENDE_DES_DUMPS = "\n--\n-- PostgreSQL database dump complete\n--\n";

export type Stand = {
  /** Ordner mit haben.sql.gz, wie ihn pruefen als Argument bekommt */
  stand: string;
  /** Wurzel des Snapshots; die Belege liegen darunter in belege/ */
  snapshot: string;
  /** Ersatz für die Programme restic und backup-datei des Backup-Images */
  bin: string;
  /** Alle Snapshots, je einer in einem Ordner mit seiner ID, dazu snapshots.json */
  repository: string;
};

/** Ein Snapshot in der Ausgabe von restic snapshots --json, soweit pruefen sie liest */
type Snapshot = { short_id: string; time: string; hostname: string; tags?: string[] };

const snapshotsSchreiben = (s: Stand, liste: Snapshot[]) => writeFileSync(join(s.repository, "snapshots.json"), JSON.stringify(liste));

/** Einen weiteren Snapshot anlegen; mit `pruefwert` liegt pruefwert.txt mit diesem Inhalt in seinem Stand */
export function weitererSnapshot(s: Stand, snapshot: { id: string; zeit: string; host?: string; tags?: string[]; pruefwert?: string }) {
  const ordner = join(s.repository, snapshot.id, STAND_IM_SNAPSHOT);
  mkdirSync(ordner, { recursive: true });
  writeFileSync(join(ordner, "haben.sql.gz"), "");
  if (snapshot.pruefwert !== undefined) writeFileSync(join(ordner, "pruefwert.txt"), snapshot.pruefwert);
  const bisher: Snapshot[] = JSON.parse(readFileSync(join(s.repository, "snapshots.json"), "utf8"));
  const neu = { short_id: snapshot.id, time: snapshot.zeit, hostname: snapshot.host ?? "haben", tags: snapshot.tags ?? ["haben"] };
  // Neueste zuerst: Auf die Reihenfolge in der Ausgabe von restic darf sich pruefen nicht verlassen
  snapshotsSchreiben(s, [neu, ...bisher]);
}

/*
 * restic, wie es sich in Version 0.20.0 verhält: ls nennt zuerst den Snapshot und dann jeden Pfad, für einen fehlenden
 * nur den Snapshot, beides mit Exit 0; dump endet bei einem fehlenden Pfad mit 1.
 */
const restic = (repository: string) => `#!/bin/sh
case "$1" in
  snapshots) exec cat "${repository}/snapshots.json" ;;
  ls) [ -d "${repository}/$2" ] || { echo "Fatal: no matching ID found for prefix $2" >&2; exit 1; }
    echo "snapshot $2 of [$3] filtered by [$3]:"; cd "${repository}/$2" && [ ! -e ".$3" ] || find ".$3" | cut -c2- ;;
  dump) exec cat "${repository}/$2$3" ;;
  *) echo "restic $1 ist im Test nicht nachgebildet" >&2; exit 2 ;;
esac
`;

/** Ein Ersatzprogramm in einen Ordner legen, der vorn im PATH steht */
export function programm(bin: string, name: string, inhalt: string) {
  writeFileSync(join(bin, name), inhalt);
  chmodSync(join(bin, name), 0o755);
}

/** Ein neuer Stand in einem eigenen Ordner unter `arbeit`, noch ohne Dump (dumpAblegen) */
export function neuerStand(arbeit: string): Stand {
  const wurzel = mkdtempSync(join(arbeit, "stand-"));
  const stand = join(wurzel, "stand");
  const repository = join(wurzel, "repository");
  const snapshot = join(repository, GEPRUEFT);
  const bin = join(wurzel, "bin");
  for (const ordner of [stand, join(snapshot, "belege"), bin]) mkdirSync(ordner, { recursive: true });
  // backup-datei liest im Backup-Image eine Datei aus dem Snapshot BACKUP_SNAPSHOT
  programm(bin, "backup-datei", `#!/bin/sh\nexec restic dump "$BACKUP_SNAPSHOT" "$1"\n`);
  programm(bin, "restic", restic(repository));
  const s = { stand, snapshot, bin, repository };
  snapshotsSchreiben(s, [{ short_id: GEPRUEFT, time: "2026-12-25T03:15:00.123456789+01:00", hostname: "haben", tags: ["haben"] }]);
  return s;
}

/** `sql` als vollständigen Dump des Stands ablegen */
export function dumpAblegen(s: Stand, sql: string) {
  writeFileSync(join(s.stand, "haben.sql.gz"), gzipSync(`${sql}${ENDE_DES_DUMPS}`));
}

/** Ein Skript des Backup-Images auf dem Stand, mit der Testdatenbank als laufender Datenbank und `env` zusätzlich (undefined entfernt) */
function skript(datei: string, s: Stand, env: Record<string, string | undefined>): SpawnSyncReturns<string> {
  const url = new URL(testDatabaseUrl!);
  const umgebung: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${s.bin}:${process.env.PATH}`,
    BACKUP_SNAPSHOT: GEPRUEFT,
    BACKUP_HOST: "haben",
    BACKUP_TAG: "haben",
    BACKUP_STATE: "/var/lib/haben-backup",
    RESTORE_CHECK_FILES: "20",
    PGHOST: url.hostname,
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: url.pathname.slice(1),
    STORAGE_ENCRYPTION_KEY: undefined,
    STORAGE_ENCRYPTION_KEY_FILE: undefined,
    ...env,
  };
  for (const [name, wert] of Object.entries(umgebung)) if (wert === undefined) delete umgebung[name];
  return spawnSync(fileURLToPath(new URL(datei, import.meta.url)), [s.stand], { encoding: "utf8", env: umgebung });
}

/** Test-Restore des Stands */
export const pruefen = (s: Stand, env: Record<string, string | undefined> = {}) => skript("./pruefen", s, env);

/** Den Stand der Testdatenbank ablegen, ohne Jahresarchive */
export const ablegen = (s: Stand, env: Record<string, string | undefined> = {}) => skript("./ablegen", s, { BACKUP_EXPORT: "false", ...env });

/** Die Zusammenfassung: letzte Zeile auf stdout */
export const zusammenfassung = (lauf: SpawnSyncReturns<string>) => lauf.stdout.trim().split("\n").at(-1);
