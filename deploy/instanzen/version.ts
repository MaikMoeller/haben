/**
 * Feste Version statt latest (#3206): Version ermitteln und vergleichen, `image:` je Dienst in compose.override.yml
 * eintragen und die Images lesen, wie Compose sie zusammensetzt. Ein `docker compose up -d` von Hand startet so genau
 * die eingetragene Version, nie das zuletzt geladene latest.
 */
import { compose, umgebungFuerDocker } from "./ausfuehren.ts";
import { abbrechen, type Kontext } from "./kontext.ts";

/**
 * Der Caddy der Instanzen und des gemeinsamen Proxys; Renovate hebt die Zeile an (.github/renovate.json5). Ein
 * laufender gemeinsamer Caddy kommt erst mit `update --caddy` darauf.
 */
export const CADDY_IMAGE = "caddy:2.11.9";

/** Die Images je Dienst ohne Registry und Tag, wie in deploy/compose.yml; der Caddy nimmt CADDY_IMAGE */
const IMAGES: Record<string, string> = { app: "haben", db: "haben-db", backup: "haben-backup", restore: "haben-backup" };

/**
 * Registry und Namensraum aus einer Zeile `image:` mit einem Image von Haben, etwa „ghcr.io/speicherstadt/“ aus dem
 * Compose-Generator (docs/assets/javascripts/compose-generator.js); undefined bei jeder anderen Zeile
 */
const praefixVon = (zeile: string) => /^\s*image:\s*["']?(\S*\/)haben(-db|-backup)?(:[^\s"'#]*)?["']?\s*(#.*)?$/.exec(zeile)?.[1];

/** x.y.z oder ein Release Candidate x.y.z-rc.N, wie die Tags vX.Y.Z der Releases (docs/entwicklung.md, Release Candidates) */
const FORMAT = /^v?(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/;

/** Die Version ohne führendes v; bricht ab, wenn sie keine Release-Version ist */
export function versionPruefen(text: string): string {
  if (!FORMAT.test(text)) abbrechen(`Version in der Form x.y.z (oder x.y.z-rc.N) angeben, etwa 0.18.0: ${text}`);
  return text.replace(/^v/, "");
}

/** Ist `text` eine Release-Version (x.y.z oder x.y.z-rc.N)? */
export function istVersion(text: string): boolean {
  return FORMAT.test(text);
}

/** < 0, wenn a älter ist als b; ein Release Candidate ist älter als die fertige Version */
export function vergleichen(a: string, b: string): number {
  const teile = (v: string) => {
    const [, major, minor, patch, rc] = FORMAT.exec(v) ?? [];
    return [major, minor, patch, rc ?? String(Number.MAX_SAFE_INTEGER)].map(Number);
  };
  const [x, y] = [teile(a), teile(b)];
  return x.map((n, i) => n - (y[i] ?? 0)).find((d) => d !== 0) ?? 0;
}

export const RELEASE_URL = "https://api.github.com/repos/Speicherstadt/haben/releases/latest";

/**
 * Das neueste Release: steht der Checkout auf einem Release-Tag, dieser Tag (compose.yml und Werkzeug passen dann zu
 * ihm), sonst GitHub releases/latest wie in apps/web/src/server/modules/betrieb/neueste-version.ts (ohne Pre-releases).
 */
export async function neuesteVersion(k: Kontext): Promise<string> {
  const git = await k.ausfuehren(["git", "describe", "--tags", "--exact-match", "HEAD"], { cwd: k.vorlagen, env: umgebungFuerDocker(k.shell) });
  const tag = git.stdout.trim();
  if (git.code === 0 && FORMAT.test(tag) && tag.startsWith("v")) {
    k.aus(`Version ${tag.slice(1)}: Tag dieses Checkouts`);
    return tag.slice(1);
  }
  const antwort = (await k.abrufenJson(RELEASE_URL)) as { tag_name?: unknown } | null;
  const name = antwort?.tag_name;
  if (typeof name !== "string" || !/^v\d+\.\d+\.\d+$/.test(name))
    abbrechen("Das neueste Release ließ sich bei GitHub nicht ermitteln; die Version mit --version x.y.z angeben.");
  k.aus(`Version ${name.slice(1)}: neuestes Release`);
  return name.slice(1);
}

interface Block {
  /** Zeile des Schlüssels `  app:` */
  start: number;
  /** erste Zeile nach dem Block */
  ende: number;
}

/** Die Dienste unter `services:` mit ihren Zeilen; Einrückung wie in der Datei, Kommentare und Leerzeilen zählen nicht */
function dienste(zeilen: string[]): { bloecke: Map<string, Block>; ende: number; einzug: string } | null {
  const s = zeilen.findIndex((z) => /^services:\s*(#.*)?$/.test(z));
  if (s < 0) return null;
  // Bis zum nächsten Schlüssel ganz links, ohne die Leerzeilen davor
  const naechster = zeilen.findIndex((z, i) => i > s && /^[^\s#]/.test(z));
  const abschnitt = zeilen.slice(s + 1, naechster < 0 ? zeilen.length : naechster);
  const ende = s + 1 + abschnitt.findLastIndex((z) => z.trim() !== "") + 1;
  const einzug = /^(\s+)\S/.exec(abschnitt.find((z) => /^\s+[^\s#]/.test(z)) ?? "  x")?.[1] ?? "  ";
  const schluessel = new RegExp(`^${einzug}([\\w.-]+):\\s*(#.*)?$`);
  const starts = zeilen.flatMap((z, i) => (i > s && i < ende && schluessel.test(z) ? [i] : []));
  const bloecke = new Map(starts.map((start, n): [string, Block] => [schluessel.exec(zeilen[start] ?? "")?.[1] ?? "", { start, ende: starts[n + 1] ?? ende }]));
  return { bloecke, ende, einzug };
}

/**
 * Setzt `image:` der Dienste app, db, backup, restore auf `version` und caddy auf CADDY_IMAGE; alle anderen Zeilen
 * bleiben, wie sie sind. Fehlt ein Dienst oder `services:`, kommt er dazu, eine leere Datei wird eine neue. Die
 * Registry einer Zeile bleibt; neue Zeilen nehmen die der vorhandenen, ohne solche Docker Hub (tristanteu/).
 */
export function imagesSetzen(text: string, version: string): string {
  const zeilen = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  if (!dienste(zeilen)) zeilen.push("services:");
  const standard = zeilen.map(praefixVon).find((p) => p !== undefined) ?? "tristanteu/";
  const ziele: [string, (praefix: string) => string][] = [
    ...Object.entries(IMAGES).map(([d, i]): [string, (praefix: string) => string] => [d, (praefix) => `${praefix}${i}:${version}`]),
    ["caddy", () => CADDY_IMAGE],
  ];
  for (const [dienst, imageMit] of ziele) {
    const d = dienste(zeilen);
    if (!d) break;
    const block = d.bloecke.get(dienst);
    if (!block) {
      zeilen.splice(d.ende, 0, `${d.einzug}${dienst}:`, `${d.einzug}${d.einzug}image: ${imageMit(standard)}`);
      continue;
    }
    const inhalt = zeilen.slice(block.start + 1, block.ende);
    const tiefer = /^(\s+)\S/.exec(inhalt.find((z) => /^\s+[^\s#]/.test(z)) ?? "")?.[1] ?? `${d.einzug}${d.einzug}`;
    const vorhanden = inhalt.findIndex((z) => z.startsWith(`${tiefer}image:`));
    const image = imageMit(praefixVon(inhalt[vorhanden] ?? "") ?? standard);
    if (vorhanden >= 0) zeilen[block.start + 1 + vorhanden] = `${tiefer}image: ${image}`;
    else zeilen.splice(block.start + 1, 0, `${tiefer}image: ${image}`);
  }
  return `${zeilen.join("\n")}\n`;
}

/** Die Images aller Dienste, auch abgeschalteter, wie Compose sie aus allen Dateien liest; null bei einem Fehler */
export async function bilder(k: Kontext, dir: string): Promise<string[] | null> {
  const r = await compose(k, dir, ["--profile", "*", "config", "--images"]);
  return r.code === 0 ? r.stdout.split("\n").filter((z) => z.trim() !== "") : null;
}

/** Der Tag eines Images, leer ohne Tag (dann nimmt Docker latest) */
export function tagVon(image: string): string {
  const name = image.split("@")[0] ?? "";
  const stelle = name.lastIndexOf(":");
  return stelle > name.lastIndexOf("/") ? name.slice(stelle + 1) : "";
}

/** Ein Image von Haben aus jeder Registry, etwa tristanteu/haben-db oder ghcr.io/speicherstadt/haben */
const istHaben = (image: string) => /(^|\/)haben(-db|-backup)?(:|$)/.test(image);

/**
 * Images von Haben und Caddy ohne feste Version: latest, ohne Tag oder nur mit Hauptversion wie caddy:2. Eigene
 * Dienste daneben, etwa Ollama (docs/installation-anbindungen.md), legt das Werkzeug nicht fest und prüft sie nicht.
 */
export function nichtFest(liste: string[]): string[] {
  const eigene = liste.filter((image) => istHaben(image) || /(^|\/)caddy(:|$)/.test(image));
  return eigene.filter((image) => !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(tagVon(image)));
}

/** Die eingetragene Version der App (Tag von …/haben), undefined, wenn sie fehlt */
export function eingetrageneVersion(liste: string[]): string | undefined {
  const app = liste.find((image) => /(^|\/)haben(:|$)/.test(image));
  return app === undefined ? undefined : tagVon(app) || "latest";
}

/** Stehen alle Images von Haben auf `version` und alle übrigen auf einer festen Version? */
export function alleAuf(liste: string[], version: string): boolean {
  return liste.some(istHaben) && liste.filter(istHaben).every((image) => tagVon(image) === version) && nichtFest(liste).length === 0;
}

/** Die Version der laufenden App aus `haben status --json`; undefined, wenn sie sich nicht lesen lässt */
export async function laufendeVersion(k: Kontext, dir: string): Promise<string | undefined> {
  const r = await compose(k, dir, ["exec", "-T", "app", "haben", "status", "--json"]);
  try {
    const version = (JSON.parse(r.stdout) as { version?: unknown }).version;
    return r.code === 0 && typeof version === "string" && FORMAT.test(version) ? version : undefined;
  } catch {
    return undefined;
  }
}
