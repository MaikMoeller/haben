/**
 * Der gemeinsame Caddy unter <basis>/proxy: eine Datei je Domain in sites/, Caddyfile importiert alle. Jede Instanz
 * hat ein eigenes Netz zum Caddy (haben-proxy-<name>), in dem ihre App als haben-<name>:3000 erreichbar ist; der
 * Caddy hängt in allen, keine App im Netz einer anderen (#872).
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compose, docker } from "./ausfuehren.ts";
import { abbrechen, type Kontext } from "./kontext.ts";
import { CADDY_IMAGE } from "./version.ts";
import { dienste, lauf } from "./zustand.ts";

/** Das Netz zwischen Proxy und App einer Instanz; beginnt nie mit einer Ziffer und taugt so auch als YAML-Schlüssel */
export function netzFuer(name: string): string {
  return `haben-proxy-${name}`;
}

/**
 * Derselbe Block wie in compose.yml für eine einzelne Instanz und in deploy/Caddyfile, mit dem Alias als Ziel;
 * caddy-block.test.ts vergleicht die drei Stellen
 */
export function caddyBlock(domain: string, name: string): string {
  return `${domain} {
\tencode zstd gzip
\theader {
\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"
\t\tX-Content-Type-Options nosniff
\t\tReferrer-Policy same-origin
\t\tX-Frame-Options SAMEORIGIN
\t\tX-Robots-Tag "noindex, nofollow"
\t}
\t# Uploads: Teile bis 32 MiB; 50 MB lassen Platz für Formular-Overhead (#1301)
\trequest_body {
\t\tmax_size 50MB
\t}
\treverse_proxy haben-${name}:3000
}
`;
}

/** Die globalen Optionen wie in deploy/compose.yml und deploy/Caddyfile; caddy-block.test.ts vergleicht sie */
const GLOBALE_OPTIONEN = `{
\t# Kein 0-RTT über HTTP/3: Early Data ließen sich wiederholen, und Haben ändert mit einer Anfrage Daten (#1302)
\tservers {
\t\t0rtt off
\t}
}
`;

const COMPOSE = `# Gemeinsamer Caddy für alle Instanzen von Haben, angelegt von haben-instanzen.ts. Seine Netze stehen in
# compose.override.yml.
name: haben-proxy
services:
  caddy:
    image: ${CADDY_IMAGE}
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./sites:/etc/caddy/sites:ro
      - caddy:/data
volumes:
  caddy:
`;

export function proxyDir(k: Kontext): string {
  return join(k.basis, "proxy");
}

/**
 * Die Netze des Caddy als compose.override.yml: Compose liest sie neben compose.yml mit und führt die Netzlisten
 * beider Dateien zusammen (compose-go, override/merge.go, mergeNetworks), eine ältere compose.yml behält so ihr
 * gemeinsames Netz haben-proxy. Den laufenden Container hängt proxyStarten mit docker network connect ein; die Liste
 * steht trotzdem in der Datei, weil ein Neuaufbau (von Hand, neues Image) den Container allein aus den Dateien
 * erzeugt. Die Netze legt Compose im Projekt des Caddy an (kein external), ein fehlendes hält seinen Start so nicht auf.
 */
export function netzeDatei(netze: string[]): string {
  return [
    "# Von haben-instanzen.ts bei jedem `neu` aus den Instanzen neu geschrieben: je Instanz ein eigenes Netz zum Caddy.",
    "services:",
    "  caddy:",
    `    networks: [${netze.join(", ")}]`,
    "networks:",
    ...netze.flatMap((netz) => [`  ${netz}:`, `    name: ${netz}`]),
    "",
  ].join("\n");
}

/**
 * Der Wert einer Zeile `name: …`, wie Compose ihn liest: ohne Anführungszeichen und ohne Kommentar am Zeilenende.
 * Wer eine Instanz von Hand umstellt, schreibt die Zeile nicht immer wie das Werkzeug; fehlte ihr Netz deshalb beim
 * Caddy, wäre sie ohne Meldung nicht mehr erreichbar.
 */
export function netzname(zeile: string): string | undefined {
  return /^\s*name:\s*(["']?)([^"'#\s]+)\1\s*(#.*)?$/.exec(zeile)?.[2];
}

/**
 * Instanzen hinter dem gemeinsamen Caddy (Datei in sites/), deren Override-Datei das eigene Netz nennt. Eine Instanz
 * von vor #872 hängt im gemeinsamen Netz haben-proxy aus compose.yml und fehlt hier, bis sie umgestellt ist.
 */
export async function netzeDerInstanzen(k: Kontext): Promise<string[]> {
  const namen = (await readdir(join(proxyDir(k), "sites"))).filter((d) => d.endsWith(".caddy")).map((d) => d.slice(0, -".caddy".length));
  const netze: string[] = [];
  for (const name of namen.sort()) {
    const override = join(k.basis, name, "compose.override.yml");
    const zeilen = existsSync(override) ? (await readFile(override, "utf8")).split("\n") : [];
    if (zeilen.some((z) => netzname(z) === netzFuer(name))) netze.push(netzFuer(name));
  }
  return netze;
}

/** Die Datei in sites/, die schon einen Block für `domain` hat, außer der von `name`; undefined, wenn keine */
export async function domainImCaddy(k: Kontext, domain: string, name: string): Promise<string | undefined> {
  const sites = join(proxyDir(k), "sites");
  const dateien = existsSync(sites) ? (await readdir(sites)).filter((d) => d.endsWith(".caddy") && d !== `${name}.caddy`) : [];
  for (const datei of dateien) {
    if ((await readFile(join(sites, datei), "utf8")).split("\n").includes(`${domain} {`)) return join(sites, datei);
  }
  return undefined;
}

/** Legt proxy/ an, wenn es fehlt, schreibt den Eintrag der Instanz und die Netze des Caddy */
export async function proxyEintragen(k: Kontext, name: string, domain: string): Promise<void> {
  const dir = proxyDir(k);
  await mkdir(join(dir, "sites"), { recursive: true });
  if (!existsSync(join(dir, "Caddyfile")))
    await writeFile(join(dir, "Caddyfile"), `# Eine Datei je Instanz, angelegt von haben-instanzen.ts\n${GLOBALE_OPTIONEN}\nimport sites/*.caddy\n`);
  if (!existsSync(join(dir, "compose.yml"))) await writeFile(join(dir, "compose.yml"), COMPOSE);
  await writeFile(join(dir, "sites", `${name}.caddy`), caddyBlock(domain, name));
  await writeFile(join(dir, "compose.override.yml"), netzeDatei(await netzeDerInstanzen(k)));
}

/** Bricht mit der Meldung ab und nennt, wo der Caddy seine Gründe schreibt */
function caddyFehler(k: Kontext, meldung: string): never {
  abbrechen(`${meldung}; siehe: cd ${proxyDir(k)} && docker compose logs caddy`);
}

/**
 * Startet den gemeinsamen Caddy oder hängt den laufenden in das Netz der neuen Instanz, ohne ihn neu aufzubauen (#1013).
 * Ein schlichtes `up -d` baute einen laufenden Container neu auf, sobald sich seine Netze in compose.override.yml
 * ändern (das Netz zählt zum Config-Hash des Dienstes), und jede Instanz dahinter wäre kurz nicht erreichbar.
 * Stattdessen: `up -d --no-recreate` legt das Netz an, ohne den Container anzufassen, `docker network connect` hängt
 * ihn hinein, `caddy reload` liest sites/ ohne Unterbrechung neu. Läuft der Caddy nicht, unterbricht ein Neuaufbau
 * nichts; dann baut ihn `up -d` aus den Dateien auf und liest dabei auch sites/ ein.
 */
export async function proxyStarten(k: Kontext, name: string): Promise<void> {
  const dir = proxyDir(k);
  if (lauf(await dienste(k, dir), "caddy") !== "laeuft") {
    if ((await compose(k, dir, ["up", "-d"], true)).code !== 0) caddyFehler(k, "Der gemeinsame Caddy ließ sich nicht starten");
    return;
  }
  const netz = netzFuer(name);
  if ((await compose(k, dir, ["up", "-d", "--no-recreate"], true)).code !== 0) caddyFehler(k, `Das Netz ${netz} ließ sich nicht anlegen`);
  const id = (await compose(k, dir, ["ps", "-q", "caddy"])).stdout.trim();
  if (id === "" || (await docker(k, ["network", "connect", netz, id])).code !== 0)
    caddyFehler(k, `Der gemeinsame Caddy ließ sich nicht in das Netz ${netz} hängen`);
  if ((await compose(k, dir, ["exec", "-T", "caddy", "caddy", "reload", "--config", "/etc/caddy/Caddyfile"])).code !== 0)
    caddyFehler(k, "Der gemeinsame Caddy hat sites/ nicht neu eingelesen und behält die bisherige Konfiguration");
}

/** Die Zeile `image:` in proxy/compose.yml, wie proxyEintragen sie schreibt */
const CADDY_ZEILE = /^( +image: *)(\S+)$/m;

/** Das Image in proxy/compose.yml, undefined ohne gemeinsamen Caddy */
export async function caddyImage(k: Kontext): Promise<string | undefined> {
  const datei = join(proxyDir(k), "compose.yml");
  return existsSync(datei) ? CADDY_ZEILE.exec(await readFile(datei, "utf8"))?.[2] : undefined;
}

/**
 * update --caddy: den gemeinsamen Caddy auf CADDY_IMAGE anheben. Erst laden, dann neu aufbauen; lässt sich das Image
 * nicht laden, stehen Datei und Container wie vorher. Der Neuaufbau nimmt die Netze aus compose.override.yml, in die
 * proxyEintragen jede Instanz schreibt, bevor proxyStarten den laufenden Container einhängt.
 */
export async function caddyAnheben(k: Kontext): Promise<void> {
  const dir = proxyDir(k);
  const datei = join(dir, "compose.yml");
  const vorher = existsSync(datei) ? await readFile(datei, "utf8") : undefined;
  if (vorher === undefined || !CADDY_ZEILE.test(vorher)) abbrechen(`Keinen gemeinsamen Caddy gefunden: ${datei} fehlt oder hat keine Zeile image:.`);
  if (CADDY_ZEILE.exec(vorher)?.[2] === CADDY_IMAGE) {
    k.aus(`Der gemeinsame Caddy steht schon auf ${CADDY_IMAGE}.`);
    return;
  }
  await writeFile(datei, vorher.replace(CADDY_ZEILE, `$1${CADDY_IMAGE}`));
  if ((await compose(k, dir, ["pull", "--policy", "missing"], true)).code !== 0) {
    await writeFile(datei, vorher);
    caddyFehler(k, `${CADDY_IMAGE} ließ sich nicht laden; der gemeinsame Caddy bleibt, wie er ist`);
  }
  if (lauf(await dienste(k, dir), "caddy") !== "laeuft") {
    k.aus(`${CADDY_IMAGE} eingetragen; der gemeinsame Caddy läuft nicht und startet beim nächsten Start damit.`);
    return;
  }
  if ((await compose(k, dir, ["up", "-d"], true)).code !== 0) caddyFehler(k, `Der gemeinsame Caddy ließ sich mit ${CADDY_IMAGE} nicht starten`);
  k.aus(`Der gemeinsame Caddy läuft jetzt mit ${CADDY_IMAGE}.`);
}
