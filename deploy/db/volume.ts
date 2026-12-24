import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, statfsSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MAX_PLAETZE_BYTES = 8192;

// Der DB-Schlüssel ist zufällig und binär. Nie als Argument oder Umgebungsvariable an cryptsetup übergeben.
function befehl(name: string, args: string[], input?: Buffer): string {
  try {
    return execFileSync(name, args, { input, stdio: ["pipe", "pipe", "pipe"], encoding: "utf8" }).trim();
  } catch {
    console.error(`haben-db: ${name} ist fehlgeschlagen.`);
    throw new Error("Datenverzeichnis konnte nicht vorbereitet werden.");
  }
}

function pruefePfad(datei: string, ordner = false) {
  const stat = lstatSync(datei);
  if (ordner ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw new Error("Unerwarteter Pfad im verschlüsselten Volume.");
  return stat;
}

function mapping(datei: string) {
  const uuid = befehl("cryptsetup", ["luksUUID", datei]);
  if (!/^[0-9a-f-]{36}$/.test(uuid)) throw new Error("Ungültige LUKS-UUID.");
  return `haben-${uuid}`;
}

/** Nach einem Abbruch zwischen open und close --deferred. Ein Klon hat dieselbe UUID, aber ein anderes Loop-Gerät. */
function aufraeumen(datei: string) {
  const name = mapping(datei);
  const info = spawnSync("dmsetup", ["info", name]);
  if (info.error || info.status === null) throw new Error("Die Gerätezuordnung konnte nicht geprüft werden.");
  if (info.status !== 0) return;
  const loop = befehl("losetup", ["--noheadings", "--output", "MAJ:MIN", "--associated", datei]);
  // dmsetup trennt die Zahl der Geräte und den Doppelpunkt mit einem Tabulator oder Leerzeichen.
  const geraet = /^1 dependencies[ \t]+:[ \t]*\((\d+),[ \t]*(\d+)\)$/.exec(befehl("dmsetup", ["deps", name]));
  if (!geraet || loop !== `${geraet[1]}:${geraet[2]}`) {
    throw new Error("Gleiche LUKS-UUID auf einem anderen Gerät. Zuordnung prüfen.");
  }
  befehl("cryptsetup", ["close", name]);
}

export function pruefeVolume(base: string) {
  const ordner = join(base, ".haben-luks");
  const datei = join(ordner, "postgres.luks");
  const plaetze = join(ordner, "plaetze");
  const ziel = join(ordner, "daten");
  // Nur eine neue Instanz initialisieren. Eine vorhandene Datenbank darf weder verdeckt noch überschrieben werden.
  const bestand = readdirSync(base).filter((name) => name !== "lost+found");
  if (bestand.some((name) => name !== ".haben-luks")) throw new Error("Vorhandener Datenbestand. Für den Versuch ein leeres Volume verwenden.");
  if (!bestand.length) return { datei, plaetze, ziel, neu: true };
  pruefePfad(ordner, true);
  pruefePfad(datei);
  const { size } = pruefePfad(plaetze);
  if (size === 0 || size > MAX_PLAETZE_BYTES) throw new Error("Ungültige Größe der Schlüsselplätze.");
  pruefePfad(ziel, true);
  if (readdirSync(ziel).length) throw new Error("Datenverzeichnis bereits belegt.");
  aufraeumen(datei);
  return { datei, plaetze, ziel, neu: false };
}

type Volume = ReturnType<typeof pruefeVolume>;

// Mit dem Volume wachsen. Das Abbild belegt auf dem äußeren Dateisystem nur die beschriebenen Blöcke.
// Zehn Prozent Platz bleiben für das äußere Dateisystem. Ein kleineres Volume verkleinert das Abbild nie.
function groesse(datei: string) {
  const { bavail, bsize } = statfsSync(datei);
  const { size, blocks } = lstatSync(datei);
  const mib = 1024 * 1024;
  const bytes = Math.floor(((bavail * bsize + blocks * 512) * 0.9) / mib) * mib;
  if (bytes < 256 * mib && !size) throw new Error("Zu wenig Platz für die Datenbank.");
  return Math.max(bytes, size);
}

function anlegen({ datei, plaetze, ziel }: Volume, key: Buffer, slots: Buffer) {
  mkdirSync(dirname(datei), { mode: 0o700 });
  mkdirSync(ziel, { mode: 0o700 });
  writeFileSync(datei, "", { flag: "wx", mode: 0o600 });
  truncateSync(datei, groesse(datei));
  befehl("cryptsetup", ["luksFormat", "--batch-mode", "--type", "luks2", "--cipher", "aes-xts-plain64", "--pbkdf", "pbkdf2", "--key-file", "-", datei], key);
  // Erst vollständig geschriebene Schlüsselplätze beim nächsten Start anbieten.
  const temp = `${plaetze}.neu`;
  writeFileSync(temp, slots, { flag: "wx", mode: 0o600, flush: true });
  renameSync(temp, plaetze);
}

// Compose gibt loop-control und die Gerätegruppe frei. Der Geräteknoten selbst fehlt im Container.
// Nur den vom Kernel als frei gemeldeten Knoten anlegen, ohne ein Gerät einer anderen Instanz zu lösen.
function loopKnoten() {
  const frei = befehl("losetup", ["--find"]);
  const nummer = /^\/dev\/loop(\d+)(?: \(lost\))?$/.exec(frei)?.[1];
  if (!nummer) throw new Error("Kein freies Loop-Gerät.");
  const pfad = `/dev/loop${nummer}`;
  if (!existsSync(pfad)) befehl("mknod", ["-m", "600", pfad, "b", "7", nummer]);
}

export function oeffnen(volume: Volume, key: Buffer, slots: Buffer): boolean {
  const { datei, ziel, neu } = volume;
  if (neu) anlegen(volume, key, slots);
  const name = mapping(datei);
  const geraet = `/dev/mapper/${name}`;
  if (!neu) {
    const test = spawnSync("cryptsetup", ["open", "--test-passphrase", "--key-file", "-", datei], { input: key });
    if (test.status === 2) return false;
    if (test.status !== 0) throw new Error("LUKS-Prüfung fehlgeschlagen.");
    truncateSync(datei, groesse(datei));
  }
  loopKnoten();
  befehl("cryptsetup", ["open", "--disable-keyring", "--key-file", "-", datei, name], key);
  try {
    if (neu) befehl("mkfs.ext4", ["-q", "-E", "nodiscard", geraet]);
    befehl("mount", ["-o", "nodev,nosuid,noexec", geraet, ziel]);
    if (!neu) befehl("resize2fs", [geraet]);
    // Das letzte Aushängen räumt auch bei SIGKILL auf dem alten Knoten auf, bevor das Volume wechselt.
    befehl("cryptsetup", ["close", "--deferred", name]);
    // Postgres wechselt nach dem Start von root zum eigenen Nutzer. Das Abbild bleibt nur für root lesbar.
    chmodSync(dirname(datei), 0o711);
    return true;
  } catch (error) {
    if (spawnSync("mountpoint", ["-q", ziel]).status === 0) befehl("umount", [ziel]);
    spawnSync("cryptsetup", ["close", name]);
    throw error;
  }
}
