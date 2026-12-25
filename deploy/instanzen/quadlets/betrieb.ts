/** Laufender Betrieb mit Quadlets: status, update, firmen, backup-zeit, sperren und entsperren */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { exklusiv } from "../betriebszustand.ts";
import { adressen, firmenListe, firmenname, pruefeOhneGruppen, veraltet } from "../firmen.ts";
import { auswaehlen, type Instanz } from "../instanzen.ts";
import { abbrechen, type Kontext } from "../kontext.ts";
import { tabelle } from "../liste.ts";
import { pruefeBackupZeit } from "../pruefen.ts";
import { NACHWEIS, nurLesbar } from "../sperren.ts";
import { type Abfrage, statusAus } from "../status.ts";
import type { UpdateAngaben } from "../update.ts";
import { alleAuf, eingetrageneVersion, istVersion, neuesteVersion, vergleichen } from "../version.ts";
import { bilder, containerDatei, dateiErsetzen, einheit, ENV, imageAus, instanzMit, quadletInstanzen, timerDatei, versionEintragen } from "./ablage.ts";
import { bilderLaden, podman, systemctl, unitsEinlesen } from "./podman.ts";
import { caddyAnheben, caddyImage } from "./proxy.ts";
import { rohSetzen } from "./umgebungsdatei.ts";
import { zeitSetzen } from "./vorlagen.ts";
import { appStatus, laeuft, lauf, logs, neuStarten } from "./zustand.ts";

export const ABFRAGE: Abfrage = {
  instanzen: quadletInstanzen,
  zustand: (k, i) => lauf(k, einheit(i.name, "app")),
  app: (k, i) => appStatus(k, i.name),
  bilder: (k, i) => bilder(k, i.name),
  caddy: caddyImage,
};

/** Laufende Instanzen mit ihrer Version; bricht vor der ersten Änderung ab, wenn `ziel` älter ist oder sein könnte */
async function laufendeVersionen(k: Kontext, liste: Instanz[], ziel: string): Promise<Map<string, string>> {
  const laufend = new Map<string, string>();
  for (const { name } of liste) {
    if (!(await laeuft(k, name, "Nichts geändert."))) continue;
    const version = statusAus(await appStatus(k, name))?.version ?? eingetrageneVersion((await bilder(k, name)) ?? []);
    if (version === undefined || !istVersion(version)) abbrechen(`Die laufende Version von ${name} ist unbekannt, ${ziel} könnte älter sein; nichts geändert.`);
    if (vergleichen(ziel, version) < 0)
      abbrechen(
        `${ziel} ist älter als die laufende Version von ${name} (${version}); nichts geändert. Zurück nur mit dem Backup davor (docs/installation-backup.md, „Update zurücknehmen“).`,
      );
    laufend.set(name, version);
  }
  return laufend;
}

async function aktualisieren(k: Kontext, { name }: Instanz, ziel: string, laufend: string): Promise<void> {
  const nicht = `${name} und die folgenden Instanzen sind nicht aktualisiert.`;
  if (laufend === ziel && alleAuf((await bilder(k, name)) ?? [], ziel)) return k.aus(`schon auf ${ziel}`);
  // Type=oneshot: start kehrt erst nach dem Backup zurück und scheitert mit ihm
  if ((await systemctl(k, ["start", einheit(name, "backup")])).code !== 0)
    abbrechen(`${name}: Sicherung vor dem Update fehlgeschlagen; siehe: ${logs(name, "backup")}. ${nicht}`);
  const zurueck = await versionEintragen(k, name, ziel);
  const images = (await bilder(k, name)) ?? [];
  if (!alleAuf(images, ziel) || !(await bilderLaden(k, images))) {
    await zurueck();
    // Sonst gälten die Units wegen ihres neuen Zeitstempels als geändert, und export lehnte die Instanz ab
    await unitsEinlesen(k);
    abbrechen(
      `${name}: Die Images von ${ziel} konnten nicht geladen werden; die Units stehen wieder wie vorher, die App läuft weiter mit ${laufend}. ${nicht}`,
    );
  }
  await unitsEinlesen(k);
  if (!(await neuStarten(k, name, ["db", "app"])))
    abbrechen(
      `${name}: Die App ist nach dem Update nicht gesund (etwa eine fehlgeschlagene Migration); siehe: ${logs(name)}. Die folgenden Instanzen sind nicht aktualisiert.`,
    );
  k.aus("aktualisiert");
}

export async function update(k: Kontext, a: UpdateAngaben): Promise<void> {
  if (a.caddy) return caddyAnheben(k);
  const liste = auswaehlen(await quadletInstanzen(k.basis), a.namen);
  const ziel = a.version ?? (await neuesteVersion(k));
  return exklusiv(k, liste, async () => {
    const laufend = await laufendeVersionen(k, liste, ziel);
    for (const i of liste) {
      k.aus(`== ${i.name}`);
      const version = laufend.get(i.name);
      if (version === undefined) k.aus("gestoppt, übersprungen");
      else await aktualisieren(k, i, ziel, version);
    }
  });
}

/** Setzt Werte in haben.env; false, wenn sich nichts ändert */
async function envAendern(i: Instanz, werte: Record<string, string>): Promise<boolean> {
  const datei = join(i.dir, ENV);
  const alt = await readFile(datei, "utf8");
  const neu = Object.entries(werte).reduce((text, [key, wert]) => rohSetzen(text, key, wert), alt);
  if (neu !== alt) await dateiErsetzen(datei, neu, 0o600);
  return neu !== alt;
}

export async function firmen(k: Kontext, namen: string[]): Promise<void> {
  const alle = await quadletInstanzen(k.basis);
  const gewaehlt = auswaehlen(alle, namen);
  return exklusiv(k, gewaehlt, async () => {
    const liste = firmenListe(gewaehlt.map((i) => ({ instanz: i.name, name: firmenname(i), domain: i.env.get("DOMAIN") ?? "" })));
    const portal = gewaehlt.find((i) => i.env.get("HABEN_FIRMENPORTAL_URL"));
    if (portal) abbrechen(`${portal.name} nutzt das Firmenportal (HABEN_FIRMENPORTAL_URL); nichts geändert.`);
    pruefeOhneGruppen(gewaehlt);
    const laufend: Instanz[] = [];
    for (const i of gewaehlt) if (await laeuft(k, i.name, "Nichts geändert.")) laufend.push(i);
    for (const i of gewaehlt) await envAendern(i, { HABEN_FIRMEN: liste });
    // Auch ohne Änderung an der Datei: Ein abgebrochener Lauf lässt Apps mit der alten Liste zurück
    for (const i of laufend) {
      const aktuell = await podman(k, ["exec", einheit(i.name, "app"), "printenv", "HABEN_FIRMEN"]);
      if (aktuell.code === 0 && aktuell.stdout.trimEnd() === liste) continue;
      if (!(await neuStarten(k, i.name, ["app"])))
        abbrechen(
          `${i.name}: Die App ist nach dem Neustart nicht gesund; siehe: ${logs(i.name)}. Alle gewählten Instanzen haben die neue Liste, die folgenden laufen noch mit der alten.`,
        );
    }
    for (const zeile of tabelle(gewaehlt.map((i) => [i.name, i.env.get("DOMAIN") ?? "", firmenname(i)]))) k.aus(zeile);
    const gestoppt = gewaehlt.filter((i) => !laufend.includes(i));
    if (gestoppt.length > 0) k.aus(`Gestoppt, nur ${ENV} geändert: ${gestoppt.map((i) => i.name).join(" ")}`);
    for (const [name, genannt] of veraltet(alle, gewaehlt, adressen(liste)))
      k.aus(`Hinweis: ${name} ist nicht gewählt und nennt in HABEN_FIRMEN noch ${genannt.join(", ")}; sie bleibt unverändert.`);
  });
}

export async function backupZeit(k: Kontext, angaben: string[]): Promise<void> {
  const [name, zeit] = angaben;
  if (angaben.length !== 2 || name === undefined || zeit === undefined) abbrechen("Aufruf: bun deploy/instanzen/haben-instanzen.ts backup-zeit <name> HH:MM");
  pruefeBackupZeit(zeit, "backup-zeit");
  const i = await instanzMit(k, name);
  return exklusiv(k, [i], async () => {
    const datei = timerDatei(k, name);
    const timer = `${einheit(name, "backup")}.timer`;
    await dateiErsetzen(datei, zeitSetzen(await readFile(datei, "utf8"), zeit));
    await unitsEinlesen(k);
    if ((await systemctl(k, ["try-restart", timer])).code !== 0)
      abbrechen(`${name}: ${timer} ließ sich nicht neu starten; die Uhrzeit steht schon in ${datei}.`);
    k.aus(`${name}: Das Backup läuft täglich um ${zeit}. App und Datenbank laufen weiter.`);
  });
}

/** Ein fester Tag kann inzwischen auf ein anderes lokales Image zeigen: Der Neustart zöge dann ungewollt eine andere Version */
export async function pruefeImage(k: Kontext, name: string): Promise<void> {
  const image = imageAus(await readFile(containerDatei(k, name, "app"), "utf8")) ?? "";
  if (!istVersion(image.split(":").at(-1) ?? "")) abbrechen(`${name}: Trage zuerst mit update eine feste App-Version ein.`);
  const laufend = await podman(k, ["container", "inspect", "--format", "{{.Image}}", einheit(name, "app")]);
  const lokal = await podman(k, ["image", "inspect", "--format", "{{.Id}}", image]);
  if (laufend.code !== 0) abbrechen(`${name}: Die App muss laufen.`);
  if (lokal.code !== 0 || lokal.stdout.trim() !== laufend.stdout.trim())
    abbrechen(`${name}: Die laufende App und das eingetragene Image stimmen nicht überein.`);
}

export async function sperren(k: Kontext, namen: string[], gesperrt: boolean): Promise<void> {
  const [name] = namen;
  if (namen.length !== 1 || !name) abbrechen(`Aufruf: ${gesperrt ? "sperren" : "entsperren"} <name>`);
  const i = await instanzMit(k, name);
  await pruefeImage(k, name);
  await nurLesbar(k, i, ABFRAGE.app);
  if (!gesperrt) await rm(join(i.dir, NACHWEIS), { force: true });
  await envAendern(i, { HABEN_READONLY: String(gesperrt) });
  if (!(await neuStarten(k, name, ["app"])))
    abbrechen(`${name}: HABEN_READONLY=${gesperrt} steht in ${ENV}, aber der Neustart der App ist fehlgeschlagen; siehe: ${logs(name)}`);
  if ((await nurLesbar(k, i, ABFRAGE.app)) !== gesperrt) abbrechen(`${name}: Die App hat HABEN_READONLY=${gesperrt} aus ${ENV} nicht übernommen.`);
  k.aus(`${name}: Die Instanz ist ${gesperrt ? "nur lesbar" : "wieder beschreibbar"}.`);
}
