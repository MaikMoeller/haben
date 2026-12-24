import { datenquellen } from "./betriebszustand.ts";
import { createHash, createHmac } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { compose } from "./ausfuehren.ts";
import type { Instanz } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { containerDerInstanz, einzelneInstanz, konfiguration, NACHWEIS } from "./sperren.ts";
import { appStatus, statusAus } from "./status.ts";

const SUMMEN = "PRUEFSUMMEN.txt";

/** Außerhalb der Instanz, auch bei einem verlinkten Elternverzeichnis. Ein Doppelpunkt würde den -v-Aufruf ändern. */
async function exportZiel(i: Instanz, pfad: string): Promise<string> {
  const absolut = resolve(pfad);
  const ziel = join(await realpath(dirname(absolut)), basename(absolut));
  const weg = relative(await realpath(i.dir), ziel);
  if (ziel.includes(":") || !(weg === ".." || weg.startsWith(`..${sep}`)))
    abbrechen("Das Exportverzeichnis muss außerhalb der Instanz liegen, ohne Doppelpunkt im Pfad.");
  return ziel;
}

async function regulaereDatei(pfad: string) {
  const stat = await lstat(pfad);
  if (!stat.isFile() || stat.size === 0) abbrechen(`${pfad} ist keine reguläre, gefüllte Datei.`);
  return stat;
}

/** Jahresarchive können mehrere Gigabyte groß sein. Auch beim Prüfen nie das ganze Archiv in den Speicher laden. */
async function archivPruefen(k: Kontext, ziel: string, datei: string, summe: string): Promise<void> {
  const pfad = join(ziel, datei);
  await regulaereDatei(pfad);
  const hash = createHash("sha256");
  for await (const stueck of createReadStream(pfad)) hash.update(stueck);
  if (hash.digest("hex") !== summe) abbrechen(`${datei}: Die Prüfsumme stimmt nicht.`);
  const unzip = (option: string) => k.ausfuehren(["unzip", option, datei], { cwd: ziel, env: { PATH: k.shell.PATH ?? "/usr/bin:/bin" } });
  const liste = await unzip("-Z1");
  if (liste.code !== 0) abbrechen(`${datei}: Das Archiv lässt sich nicht prüfen. Ist unzip mit ZipInfo installiert?`);
  const inhalt = new Set(liste.stdout.split("\n"));
  // haben export liefert bei fehlenden Belegdateien einen erfolgreichen Exit-Code (#948).
  if (inhalt.has("FEHLER.txt")) abbrechen(`${datei}: Dateien fehlen, siehe FEHLER.txt im Archiv.`);
  const pflicht = ["LIESMICH.txt", "protokoll/audit.csv", "protokoll/pruefwert.txt", "pruefsummen.sha256", "index.xml"];
  if (pflicht.some((name) => !inhalt.has(name)) || (await unzip("-tqq")).code !== 0) abbrechen(`${datei}: Das Jahresarchiv ist unvollständig oder beschädigt.`);
}

/** Die Liste schreibt haben export zuletzt. Nur Jahresarchive dieses Laufs, keine Links, Reste oder fehlenden Jahre. */
async function pruefen(k: Kontext, ziel: string): Promise<string> {
  if (!(await lstat(ziel)).isDirectory()) abbrechen("Das Exportziel muss ein eigenes Verzeichnis sein.");
  const datei = join(ziel, SUMMEN);
  if ((await regulaereDatei(datei)).size > 64 * 1024) abbrechen(`${SUMMEN} ist zu groß.`);
  const summen = await readFile(datei, "utf8");
  const uebrig = new Set(await readdir(ziel));
  uebrig.delete(SUMMEN);
  for (const zeile of summen.trimEnd().split("\n")) {
    const [, summe, name] = /^([a-f0-9]{64}) {2}(Haben-\d{4}-\d{4}-\d{2}-\d{2}\.zip)$/.exec(zeile) ?? [];
    if (!summe || !name || !uebrig.delete(name)) abbrechen(`${SUMMEN}: Ungültiger Eintrag oder fehlendes Archiv.`);
    await archivPruefen(k, ziel, name, summe);
  }
  if (uebrig.size) abbrechen(`Im Export liegen Dateien ohne Eintrag in ${SUMMEN}.`);
  return summen;
}

/** Nur dieselbe gesperrte App mit derselben Datenbank und Konfiguration kann ihren eigenen Export zum Löschen verwenden. */
async function stand(k: Kontext, i: Instanz): Promise<string | null> {
  const config = await konfiguration(k, i);
  const ids = await containerDerInstanz(k, i);
  await datenquellen(k, i, ids, config);
  if (statusAus(await appStatus(k, i.dir))?.readonly !== true) return null;
  return createHash("sha256")
    .update(JSON.stringify([await realpath(i.dir), ids, config]))
    .update(await readFile(join(i.dir, ".env")))
    .digest("hex");
}

function nachweis(ziel: string, zustand: string, summen: string) {
  return JSON.stringify({
    ziel,
    pruefwert: createHmac("sha256", zustand)
      .update(JSON.stringify([ziel, summen]))
      .digest("hex"),
  });
}

export async function exportieren(k: Kontext, angaben: string[]): Promise<void> {
  const [name, pfad] = angaben;
  if (angaben.length !== 2 || !name || !pfad) abbrechen("Aufruf: export <name> <verzeichnis>");
  const i = await einzelneInstanz(k, name);
  const ziel = await exportZiel(i, pfad);
  const vorher = await stand(k, i);
  await mkdir(ziel, { mode: 0o700, recursive: true });
  if (!(await lstat(ziel)).isDirectory() || (await readdir(ziel)).length) abbrechen("Nimm ein leeres Exportverzeichnis ohne Verlinkung.");
  const merker = join(i.dir, NACHWEIS);
  await rm(merker, { force: true });
  const r = await compose(k, i.dir, ["run", "--rm", "--no-deps", "-T", "-v", `${ziel}:/export`, "--entrypoint", "haben", "app", "export", "/export"], true);
  if (r.code !== 0) abbrechen(`${name}: Vollexport fehlgeschlagen. Prüfe, ob das Image haben export unterstützt und Benutzer 1000 in ${ziel} schreiben darf.`);
  const summen = await pruefen(k, ziel);
  if (vorher === null) k.fehler(`${name}: Zum Löschen musst du die Instanz erst sperren und dann erneut exportieren.`);
  else {
    if (vorher !== (await stand(k, i))) abbrechen(`${name}: Die Instanz hat sich beim Export geändert. Exportiere erneut.`);
    await writeFile(merker, nachweis(ziel, vorher, summen), { flag: "wx", mode: 0o600 });
  }
  k.aus(`${name}: Alle Jahresarchive in ${ziel} geprüft.`);
}

export async function exportPruefen(k: Kontext, i: Instanz): Promise<void> {
  const fehler = `${i.name}: Kein gültiger Vollexport. Erst sperren und mit export alle Jahre in ein leeres Verzeichnis schreiben.`;
  const merker = join(i.dir, NACHWEIS);
  if (!(await lstat(merker).catch(() => null))?.isFile()) abbrechen(fehler);
  const inhalt = await readFile(merker, "utf8");
  const pfad = (JSON.parse(inhalt) as { ziel?: unknown } | null)?.ziel;
  if (typeof pfad !== "string") abbrechen(fehler);
  const ziel = await exportZiel(i, pfad);
  const summen = await pruefen(k, ziel);
  const zustand = await stand(k, i);
  if (!zustand || nachweis(ziel, zustand, summen) !== inhalt) abbrechen(fehler);
}
