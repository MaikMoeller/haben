import { mkdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { compose, docker } from "./ausfuehren.ts";
import type { Instanz } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { pruefeName } from "./pruefen.ts";
import type { Konfiguration } from "./sperren.ts";
import { istVersion } from "./version.ts";

/** Die Auswahl kommt aus instanzen(), einzelne Namen auch direkt von der Kommandozeile. */
export async function exklusiv(k: Kontext, auswahl: string | Instanz[], ausfuehren: () => Promise<void>): Promise<void> {
  if (typeof auswahl === "string") {
    pruefeName(auswahl);
    return mitSperre(k, auswahl, ausfuehren);
  }
  // Vor der ersten Änderung alle Sperren holen. Bricht das ab, gibt jeder Aufruf seine eigene wieder frei.
  const zusammen = auswahl.reduceRight<() => Promise<void>>((weiter, i) => () => mitSperre(k, i.name, weiter), ausfuehren);
  return zusammen();
}

/** Das Verzeichnis liegt außerhalb der Instanz, damit die Sperre auch beim Löschen bis zum Schluss hält. */
async function mitSperre(k: Kontext, name: string, ausfuehren: () => Promise<void>): Promise<void> {
  const pfad = join(k.basis, `.betrieb-${name}`);
  try {
    await mkdir(pfad, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") abbrechen(`${name}: Ein anderer Befehl läuft. Prüfe ${pfad} nach einem Abbruch.`);
    throw error;
  }
  try {
    await ausfuehren();
  } finally {
    await rmdir(pfad);
  }
}

/** Auch ein fester Tag kann inzwischen auf ein anderes lokales Image zeigen. */
export async function laufendeApp(k: Kontext, i: Instanz, ids: string[], config: Konfiguration) {
  const format = '{{index .Config.Labels "com.docker.compose.service"}} {{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}}';
  const laufend = await docker(k, ["inspect", "--format", format, ...ids]);
  const dienste = laufend.stdout
    .trim()
    .split("\n")
    .map((zeile) => zeile.split(" "));
  const app = dienste.find(([name]) => name === "app");
  const image = config.services.app?.image;
  if (laufend.code !== 0 || !app?.[2] || !image || !istVersion(image.split(":").at(-1) ?? ""))
    abbrechen(`${i.name}: Trage zuerst eine feste App-Version ein. Prüfe den Stand mit status.`);
  const lokal = await docker(k, ["image", "inspect", "--format", "{{.Id}}", "--", image]);
  if (lokal.code !== 0 || lokal.stdout.trim() !== app[2]) abbrechen(`${i.name}: Die laufende App und das eingetragene Image stimmen nicht überein.`);
  return dienste;
}

/** compose run liest die Dateien neu. Vor dem Export und vor dem Löschen gegen die laufenden Dienste prüfen. */
export async function datenquellen(k: Kontext, i: Instanz, ids: string[], config: Konfiguration) {
  const dienste = await laufendeApp(k, i, ids, config);
  const stand = await compose(k, i.dir, ["config", "--hash", "*"]);
  const werte = new Set(stand.stdout.trim().split("\n"));
  for (const name of ["app", "db"]) {
    const hash = dienste.find(([dienst]) => dienst === name)?.[1];
    if (stand.code !== 0 || !hash || !/^[a-f0-9]{64}$/.test(hash) || !werte.has(`${name} ${hash}`))
      abbrechen(`${i.name}: Die laufende Konfiguration von ${name} weicht von den Compose-Dateien ab oder lässt sich nicht prüfen.`);
  }
  const { app, db } = config.services;
  const url = URL.parse(app?.environment?.DATABASE_URL ?? "");
  if (url?.hostname !== "db" || (url.port && url.port !== "5432") || url.pathname !== "/haben" || url.search)
    abbrechen(`${i.name}: Der Export braucht die Datenbank dieser Instanz aus der Compose-Vorlage.`);
  for (const [dienst, ziel, quelle] of [
    [app, "/var/lib/haben/belege", "belege"],
    [db, "/var/lib/postgresql/data", "db"],
  ] as const) {
    const mount = dienst?.volumes?.find((v) => v.target === ziel);
    const volume = config.volumes?.[quelle];
    if (mount?.type !== "volume" || mount.source !== quelle || volume?.external || volume?.name !== `${config.name}_${quelle}`)
      abbrechen(`${i.name}: Das Volume für ${ziel} gehört nicht eindeutig zur Instanz.`);
  }
}
