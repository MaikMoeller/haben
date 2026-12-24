/**
 * update: gewählte Instanzen der Reihe nach sichern, die Version fest eintragen, laden, neu starten und warten, bis die
 * App gesund ist. Stopp beim ersten Fehler; die folgenden Instanzen bleiben, wie sie sind. Die neue Version kommt erst
 * nach dem Backup in die Datei (#3206): Ein `up -d` von Hand dazwischen startete sonst ihre Migrationen ohne Backup.
 */
import { exklusiv } from "./betriebszustand.ts";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compose } from "./ausfuehren.ts";
import { auswaehlen, type Instanz, instanzen } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { caddyAnheben } from "./proxy.ts";
import { alleAuf, bilder, eingetrageneVersion, imagesSetzen, istVersion, laufendeVersion, neuesteVersion, vergleichen } from "./version.ts";
import { dienste, lauf, wartenAufApp } from "./zustand.ts";

export interface UpdateAngaben {
  /** Feste Version, geprüft; ohne gilt das neueste Release */
  version?: string;
  /** Nur den gemeinsamen Caddy anheben */
  caddy: boolean;
  namen: string[];
}

/**
 * Bricht ab, ohne etwas zu ändern, wenn eine laufende Instanz neuer ist als `ziel`: Ihre Datenbank ist schon migriert,
 * und die ältere Version startete mit ihr. Kennt die App ihre Version nicht (Image zu alt), gilt die eingetragene. Ist
 * auch die keine feste Version, lässt sich nicht vergleichen: Nur bei `latest` und dem neuesten Release (`neueste`) ist
 * das Ziel sicher nicht älter, sonst bricht update ab.
 */
async function aeltereAblehnen(k: Kontext, liste: Instanz[], ziel: string, neueste: boolean): Promise<Map<string, string | undefined>> {
  const laufend = new Map<string, string | undefined>();
  const neuer: string[] = [];
  const unbekannt: string[] = [];
  for (const { name, dir } of liste) {
    if (lauf(await dienste(k, dir), "app") !== "laeuft") continue;
    const version = (await laufendeVersion(k, dir)) ?? eingetrageneVersion((await bilder(k, dir)) ?? []);
    laufend.set(name, version);
    if (version !== undefined && istVersion(version)) {
      if (vergleichen(ziel, version) < 0) neuer.push(`${name} (${version})`);
    } else if (!(neueste && version === "latest")) unbekannt.push(`${name} (${version ?? "kein Image"})`);
  }
  if (neuer.length > 0)
    abbrechen(
      `${ziel} ist älter als die laufende Version von ${neuer.join(", ")}; nichts geändert. Zurück auf eine ältere Version nur mit dem Backup davor (docs/installation-backup.md, „Update zurücknehmen“).`,
    );
  if (unbekannt.length > 0)
    abbrechen(
      `Die laufende Version von ${unbekannt.join(", ")} ist unbekannt, ${ziel} könnte älter sein; nichts geändert. Die App nennt sie mit: docker compose exec app haben status --json. Ohne --version nimmt update bei latest das neueste Release.`,
    );
  return laufend;
}

/**
 * Trägt `ziel` in compose.override.yml ein und prüft mit Compose, dass es für alle Dienste gilt. Gibt zurück, was die
 * Datei wiederherstellt, wie sie vorher war (oder sie löscht, wenn es sie nicht gab), für einen gescheiterten pull.
 */
async function eintragen(k: Kontext, { name, dir }: Instanz, ziel: string, nicht: string): Promise<() => Promise<void>> {
  const datei = join(dir, "compose.override.yml");
  const vorher = existsSync(datei) ? await readFile(datei, "utf8") : null;
  const zurueck = () => (vorher === null ? rm(datei, { force: true }) : writeFile(datei, vorher));
  await writeFile(datei, imagesSetzen(vorher ?? "", ziel));
  if (!alleAuf((await bilder(k, dir)) ?? [], ziel)) {
    await zurueck();
    abbrechen(
      `${name}: Compose nimmt nach dem Eintragen nicht ${ziel} für alle Dienste (eine andere Datei legt image: fest?); siehe: cd ${dir} && docker compose --profile "*" config --images. ${nicht}`,
    );
  }
  return zurueck;
}

/** Eine Instanz; false, wenn sie gestoppt ist und übersprungen wurde */
async function aktualisieren(k: Kontext, instanz: Instanz, ziel: string, laufend: string | undefined): Promise<boolean> {
  const { name, dir } = instanz;
  const nicht = `${name} und die folgenden Instanzen sind nicht aktualisiert.`;
  switch (lauf(await dienste(k, dir), "app")) {
    case "fehler":
      abbrechen(`${name}: docker compose meldet einen Fehler (cd ${dir} && docker compose ps); ${nicht}`);
      break;
    case "neustart":
      abbrechen(`${name}: Die App startet ständig neu; siehe: cd ${dir} && docker compose logs app. ${nicht}`);
      break;
    case "gestoppt":
      k.aus("gestoppt, übersprungen");
      return false;
    case "laeuft":
      break;
  }
  if (laufend === ziel && alleAuf((await bilder(k, dir)) ?? [], ziel)) {
    k.aus(`schon auf ${ziel}`);
    return true;
  }
  if ((await compose(k, dir, ["exec", "-T", "backup", "backup.sh"], true)).code !== 0) abbrechen(`${name}: Sicherung vor dem Update fehlgeschlagen; ${nicht}`);
  const zurueck = await eintragen(k, instanz, ziel, nicht);
  if ((await compose(k, dir, ["pull", "--policy", "missing"], true)).code !== 0) {
    await zurueck();
    abbrechen(
      `${name}: Die Images von ${ziel} konnten nicht geladen werden; compose.override.yml steht wieder wie vorher, die App läuft weiter mit ${laufend ?? "der bisherigen Version"}. ${nicht}`,
    );
  }
  if ((await compose(k, dir, ["up", "-d"], true)).code !== 0) abbrechen(`${name}: Start fehlgeschlagen; die folgenden Instanzen sind nicht aktualisiert.`);
  if (!(await wartenAufApp(k, dir)))
    abbrechen(
      `${name}: Die App ist nach dem Update nicht gesund (etwa eine fehlgeschlagene Migration); siehe: cd ${dir} && docker compose logs app. Die folgenden Instanzen sind nicht aktualisiert.`,
    );
  k.aus("aktualisiert");
  return true;
}

export async function update(k: Kontext, a: UpdateAngaben): Promise<void> {
  if (a.caddy) return caddyAnheben(k);
  const liste = auswaehlen(await instanzen(k.basis), a.namen);
  const ziel = a.version ?? (await neuesteVersion(k));
  return exklusiv(k, liste, () => auswahlAktualisieren(k, liste, ziel, a.version === undefined));
}

async function auswahlAktualisieren(k: Kontext, liste: Instanz[], ziel: string, neueste: boolean): Promise<void> {
  const laufend = await aeltereAblehnen(k, liste, ziel, neueste);
  const uebersprungen: string[] = [];
  for (const instanz of liste) {
    k.aus(`== ${instanz.name}`);
    if (!(await aktualisieren(k, instanz, ziel, laufend.get(instanz.name)))) uebersprungen.push(instanz.name);
  }
  if (uebersprungen.length > 0) k.aus(`Nicht aktualisiert, weil gestoppt: ${uebersprungen.join(" ")}`);
}
