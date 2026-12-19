/*
 * Baut die Erweiterung „Haben für Mein ELSTER“ (apps/elster-helfer, TypeScript mit Vite) und packt sie für ein Release:
 *   bun scripts/elster-helfer/paket.ts <tag> <ausgabeordner>
 * Zwei ZIPs aus demselben Build, wie bei den anderen Erweiterungen <name>-chrome-<version>.zip (Chrome, Edge und die
 * übrigen Chromium-Browser) und <name>-firefox-<version>.zip, jeweils mit manifest.json im Hauptverzeichnis; so nimmt
 * sie browser-extension-stores.yml aus firsttris/workflows für die drei Stores.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "haben-fuer-mein-elster";
/** Kennung bei Mozilla Add-ons; mit dem ersten Upload fest, danach nie mehr ändern */
export const FIREFOX_ID = "haben-elster@haben.app";

type Browser = "chrome" | "firefox";
type Manifest = Record<string, unknown>;
const TAG = /^v(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/;

/** Version ohne v; wirft bei einem Tag, der keine Version ist */
function versionAus(tag: string): { full: string; numeric: string } {
  const match = TAG.exec(tag);
  if (!match?.[1]) throw new Error(`Tag ${tag} ist keine Version vX.Y.Z`);
  return { full: tag.slice(1), numeric: match[1] };
}

/**
 * Manifest mit der Version des Releases. Chrome nimmt in `version` nur Zahlen mit Punkt; bei einem Release Candidate
 * steht die volle Bezeichnung deshalb in `version_name` (developer.chrome.com, Manifest „version“ und „version_name“).
 */
export function releaseManifest(manifest: Manifest, tag: string): Manifest {
  const { full, numeric } = versionAus(tag);
  return full === numeric ? { ...manifest, version: numeric } : { ...manifest, version: numeric, version_name: full };
}

/**
 * Das Manifest für Firefox: Firefox kennt keinen Service Worker als Hintergrund, nur Hintergrundskripte
 * (`background.scripts`), und braucht eine feste Kennung samt Angabe, welche Daten die Erweiterung sammelt (keine).
 * `version_name` kennt Firefox nicht. Ab Firefox 140, für Android ab 142: Seitdem gilt `data_collection_permissions`
 * (MDN, „browser_specific_settings“), und Firefox erteilt die Rechte der Inhaltsskripte schon bei der Installation
 * (seit 127). Ohne die Angabe für Android meldet der Linter von Mozilla Add-ons eine Warnung.
 */
export function firefoxManifest(manifest: Manifest): Manifest {
  const { version_name: _, background, ...rest } = manifest;
  const { service_worker, ...hintergrund } = background as { service_worker: string; type?: string };
  return {
    ...rest,
    background: { ...hintergrund, scripts: [service_worker] },
    browser_specific_settings: {
      gecko: { id: FIREFOX_ID, strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } },
      gecko_android: { strict_min_version: "142.0" },
    },
  };
}

export function paketName(tag: string, browser: Browser = "chrome"): string {
  return `${NAME}-${browser}-${versionAus(tag).full}.zip`;
}

/** Baut die Erweiterung mit Vite nach dist/ und gibt den Ordner zurück */
function bauen(projekt: string): string {
  execFileSync(process.execPath, ["run", "build"], { cwd: projekt, stdio: ["ignore", "ignore", "inherit"] });
  return join(projekt, "dist");
}

/**
 * Kopiert die gebaute Erweiterung in einen leeren Ordner, setzt Version und Manifest des Browsers und packt sie; gibt
 * den Pfad des ZIPs zurück
 */
function packen(quelle: string, tag: string, ausgabe: string, browser: Browser): string {
  const arbeit = mkdtempSync(join(tmpdir(), "haben-erweiterung-"));
  try {
    cpSync(quelle, arbeit, { recursive: true });
    const manifestPfad = join(arbeit, "manifest.json");
    const manifest = releaseManifest(JSON.parse(readFileSync(manifestPfad, "utf8")) as Manifest, tag);
    writeFileSync(manifestPfad, `${JSON.stringify(browser === "firefox" ? firefoxManifest(manifest) : manifest, null, 2)}\n`);
    const zip = resolve(ausgabe, paketName(tag, browser));
    // zip -r ergänzt ein vorhandenes Archiv nur; ein ZIP aus einem früheren Lauf brächte alte Dateien mit
    rmSync(zip, { force: true });
    // -X ohne Zusatzattribute, -D ohne Einträge für Ordner: nur die Dateien, wie der Store sie erwartet
    execFileSync("zip", ["-q", "-r", "-X", "-D", zip, "."], { cwd: arbeit });
    return zip;
  } finally {
    rmSync(arbeit, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [tag, ausgabe] = process.argv.slice(2);
  if (!tag || !ausgabe) {
    console.error("Aufruf: bun scripts/elster-helfer/paket.ts <tag> <ausgabeordner>");
    process.exit(2);
  }
  const dist = bauen(fileURLToPath(new URL("../../apps/elster-helfer", import.meta.url)));
  for (const browser of ["chrome", "firefox"] as const) console.log(packen(dist, tag, ausgabe, browser));
}
