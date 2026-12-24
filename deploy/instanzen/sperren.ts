import { laufendeApp } from "./betriebszustand.ts";
import { lstat, readFile, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { compose, docker } from "./ausfuehren.ts";
import { envSetzen } from "./env-datei.ts";
import { ersetzen } from "./firmen.ts";
import { auswaehlen, type Instanz, instanzen } from "./instanzen.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { pruefeName } from "./pruefen.ts";
import { appStatus, statusAus } from "./status.ts";
import { wartenAufApp } from "./zustand.ts";

/** Der Nachweis liegt bei der Instanz, nicht im Export, den der Kunde bekommt. */
export const NACHWEIS = ".export.json";

export async function einzelneInstanz(k: Kontext, name: string): Promise<Instanz> {
  pruefeName(name);
  const alle = await instanzen(k.basis);
  const [i] = auswaehlen(alle, [name]);
  if (!i || !(await lstat(i.dir)).isDirectory()) abbrechen(`${name}: Kein eigenes Instanzverzeichnis.`);
  const projekt = i.env.get("COMPOSE_PROJECT_NAME");
  if (alle.some((andere) => andere !== i && andere.env.get("COMPOSE_PROJECT_NAME") === projekt))
    abbrechen(`${name}: Mehrere Instanzen haben dasselbe Compose-Projekt ${projekt}.`);
  return i;
}

export interface Konfiguration {
  name: string;
  services: Record<string, { image?: string; environment?: Record<string, string>; volumes?: { source: string; target: string; type: string }[] }>;
  volumes?: Record<string, { name: string; external?: boolean }>;
}

function configAus(text: string): Konfiguration | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Nur für die Prüfung im Speicher: Die aufgelöste Konfiguration enthält auch Schlüssel. */
export async function konfiguration(k: Kontext, i: Instanz): Promise<Konfiguration> {
  const r = await compose(k, i.dir, ["config", "--format", "json"]);
  const config = r.code === 0 ? configAus(r.stdout) : null;
  if (!config || config.name !== i.env.get("COMPOSE_PROJECT_NAME") || !config.services?.app)
    abbrechen(`${i.name}: Compose konnte das Projekt nicht bestätigen. Prüfe die Compose-Dateien der Instanz.`);
  return config;
}

/** Nicht allein auf den Projektnamen verlassen: Gleichnamige Projekte außerhalb der Basis könnten fremde Daten enthalten. */
export async function containerDerInstanz(k: Kontext, i: Instanz): Promise<string[]> {
  const r = await compose(k, i.dir, ["ps", "-q", "app", "db"]);
  const ids = r.stdout.trim().split("\n").sort();
  if (r.code !== 0 || ids.length !== 2 || ids.some((id) => !/^[a-f0-9]{12,64}$/.test(id))) abbrechen(`${i.name}: App und Datenbank müssen laufen.`);
  const verzeichnis = await realpath(i.dir);
  const pruefung = await docker(k, ["inspect", "--format", '{{index .Config.Labels "com.docker.compose.project.working_dir"}}', ...ids]);
  const ordner = pruefung.stdout.trimEnd().split("\n");
  if (pruefung.code !== 0 || ordner.length !== ids.length || ordner.some((dir) => dir !== verzeichnis && dir !== i.dir))
    abbrechen(`${i.name}: Die laufenden Container gehören nicht eindeutig zu ${i.dir}.`);
  return ids;
}

/** Entscheidend ist, ob die App den Schalter kennt und auswertet. Eine Umgebungsvariable allein genügt nicht. */
export async function nurLesbar(k: Kontext, i: Instanz): Promise<boolean> {
  const wert = statusAus(await appStatus(k, i.dir))?.readonly;
  if (typeof wert !== "boolean") abbrechen(`${i.name}: Die laufende App bestätigt den Nur-Lese-Modus nicht. Prüfe die Version mit haben status --json.`);
  return wert;
}

export async function sperren(k: Kontext, namen: string[], gesperrt: boolean): Promise<void> {
  const [name] = namen;
  if (namen.length !== 1 || !name) abbrechen(`Aufruf: ${gesperrt ? "sperren" : "entsperren"} <name>`);
  const i = await einzelneInstanz(k, name);
  const config = await konfiguration(k, i);
  if (config.services.app?.environment?.HABEN_READONLY === undefined)
    abbrechen(`${name}: Compose reicht HABEN_READONLY nicht an die App weiter. Kopiere die aktuelle deploy/compose.yml nach ${i.dir}.`);
  await laufendeApp(k, i, await containerDerInstanz(k, i), config);
  await nurLesbar(k, i);
  const vorher = await readFile(join(i.dir, ".env"), "utf8");
  const text = envSetzen(vorher, "HABEN_READONLY", String(gesperrt));
  if (!gesperrt) await rm(join(i.dir, NACHWEIS), { force: true });
  if (vorher !== text) await ersetzen([{ dir: i.dir, text }]);
  if ((await compose(k, i.dir, ["up", "-d", "--no-deps", "app"], true)).code !== 0 || !(await wartenAufApp(k, i.dir)))
    abbrechen(`${name}: HABEN_READONLY=${gesperrt} steht in der .env, aber der Neustart der App ist fehlgeschlagen. Prüfe docker compose logs app.`);
  if ((await nurLesbar(k, i)) !== gesperrt) abbrechen(`${name}: Die App hat HABEN_READONLY=${gesperrt} aus der .env nicht übernommen.`);
  k.aus(`${name}: Die Instanz ist ${gesperrt ? "nur lesbar" : "wieder beschreibbar"}.`);
}
