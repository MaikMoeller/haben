import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIREFOX_ID, firefoxManifest, paketName, releaseManifest } from "./paket.ts";

const manifest = { manifest_version: 3, name: "Haben für Mein ELSTER", version: "0.1.0" };

describe("releaseManifest", () => {
  it("übernimmt die Version aus dem Tag", () => {
    expect(releaseManifest(manifest, "v0.3.1")).toEqual({ ...manifest, version: "0.3.1" });
  });

  it("schreibt bei einem Release Candidate die Ziffern in version und die volle Bezeichnung in version_name", () => {
    // Chrome nimmt in version nur bis zu vier Zahlen mit Punkt, Zusätze wie -rc.2 nur in version_name
    expect(releaseManifest(manifest, "v0.4.0-rc.2")).toEqual({ ...manifest, version: "0.4.0", version_name: "0.4.0-rc.2" });
  });

  it("lehnt einen Tag ohne Version ab", () => {
    expect(() => releaseManifest(manifest, "main")).toThrow("Tag main ist keine Version vX.Y.Z");
  });
});

describe("paketName", () => {
  // Wie bei den anderen Erweiterungen (firsttris/workflows, browser-extension-stores.yml): <name>-<browser>-<version>.zip
  it("nennt die ZIPs wie der Store-Workflow es erwartet, mit der Version ohne v", () => {
    expect(paketName("v0.4.0-rc.2")).toBe("haben-fuer-mein-elster-chrome-0.4.0-rc.2.zip");
    expect(paketName("v0.4.0", "firefox")).toBe("haben-fuer-mein-elster-firefox-0.4.0.zip");
  });
});

describe("firefoxManifest", () => {
  const chrome = {
    ...manifest,
    version: "0.4.0",
    version_name: "0.4.0-rc.2",
    background: { service_worker: "service-worker-loader.js", type: "module" },
  };

  // Firefox kennt keinen Service Worker als Hintergrund, nur background.scripts (MDN, „background“)
  it("lädt den Hintergrund als Skript statt als Service Worker", () => {
    expect(firefoxManifest(chrome).background).toEqual({ scripts: ["service-worker-loader.js"], type: "module" });
  });

  // Mozilla Add-ons verlangt eine feste Kennung und die Angabe, welche Daten die Erweiterung sammelt
  it("trägt Kennung, Mindestversion und „sammelt keine Daten“ ein", () => {
    expect(firefoxManifest(chrome).browser_specific_settings).toEqual({
      gecko: { id: FIREFOX_ID, strict_min_version: "140.0", data_collection_permissions: { required: ["none"] } },
      gecko_android: { strict_min_version: "142.0" },
    });
  });

  it("lässt version_name weg, das Firefox nicht kennt, und den Rest wie für Chrome", () => {
    const { background: _b, browser_specific_settings: _s, ...rest } = firefoxManifest(chrome);
    expect(rest).toEqual({ ...manifest, version: "0.4.0" });
  });
});

/** Breite und Höhe aus dem IHDR-Block einer PNG-Datei */
function pngGroesse(datei: Buffer): [number, number] {
  return [datei.readUInt32BE(16), datei.readUInt32BE(20)];
}

describe("Icons der Erweiterung", () => {
  const quelle = new URL("../../apps/elster-helfer/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", quelle), "utf8"));

  // Ohne Icons zeigt Chrome nur einen Buchstaben; der Chrome Web Store verlangt 128 × 128 (developer.chrome.com, „icons“)
  it("bringt Icons in 16, 32, 48 und 128 Pixeln mit, als PNG in genau dieser Größe", () => {
    expect(Object.keys(manifest.icons ?? {})).toEqual(["16", "32", "48", "128"]);
    for (const [groesse, pfad] of Object.entries(manifest.icons as Record<string, string>)) {
      expect(pngGroesse(readFileSync(new URL(pfad, quelle))), pfad).toEqual([Number(groesse), Number(groesse)]);
    }
  });

  it("zeigt in der Symbolleiste dieselben Icons", () => {
    expect(manifest.action.default_icon).toEqual({ 16: manifest.icons["16"], 32: manifest.icons["32"] });
  });
});

describe("ZIP für das Release", () => {
  const out = mkdtempSync(join(tmpdir(), "haben-erweiterung-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  // Gebaut einmal für alle Tests dieses Blocks; das Skript baut die Erweiterung mit Vite und packt dist/
  const script = fileURLToPath(new URL("./paket.ts", import.meta.url));
  const zip = join(out, "haben-fuer-mein-elster-chrome-0.3.1.zip");
  const zipFirefox = join(out, "haben-fuer-mein-elster-firefox-0.3.1.zip");
  const dateien = (datei = zip) => execFileSync("unzip", ["-Z1", datei], { encoding: "utf8" }).trim().split("\n").sort();
  const gepackt = (datei = zip) => JSON.parse(execFileSync("unzip", ["-p", datei, "manifest.json"], { encoding: "utf8" }));
  beforeAll(() => {
    execFileSync(process.execPath, [script, "v0.3.1", out], { stdio: "pipe" });
  }, 120_000);

  // Der Chrome Web Store verlangt manifest.json im Hauptverzeichnis des ZIPs
  it("enthält die gebaute Erweiterung mit manifest.json im Hauptverzeichnis und der Version aus dem Tag", () => {
    expect(dateien()).toEqual(
      expect.arrayContaining([
        "manifest.json",
        "popup.html",
        "src/content.js",
        "icons/icon-16.png",
        "icons/icon-32.png",
        "icons/icon-48.png",
        "icons/icon-128.png",
      ]),
    );
    expect(gepackt().version).toBe("0.3.1");
  });

  it("enthält nur Gebautes, keine TypeScript-Quellen", () => {
    expect(dateien().filter((d) => d.endsWith(".ts"))).toEqual([]);
    expect(gepackt().content_scripts).toEqual([
      { js: ["src/content.js"], matches: ["https://www.elster.de/eportal/interpreter/eingabe/*"], run_at: "document_idle" },
    ]);
  });

  // Was eine Erweiterung als web_accessible_resources freigibt, kann die Seite abrufen und daran die Erweiterung erkennen
  it("gibt Mein ELSTER keine Dateien der Erweiterung frei", () => {
    expect(gepackt().web_accessible_resources).toBeUndefined();
  });

  // Der Hintergrund beantwortet die Inhaltsskripte (src/sitzung.ts); in Chrome als Service Worker
  it("bringt den Hintergrund als Service Worker mit", () => {
    const { service_worker } = gepackt().background;
    expect(dateien()).toContain(service_worker);
  });

  it("legt daneben dieselbe Erweiterung für Firefox, mit dem Hintergrund als Skript und der Kennung für Mozilla Add-ons", () => {
    expect(dateien(zipFirefox)).toEqual(dateien());
    const firefox = gepackt(zipFirefox);
    expect(firefox).toEqual(firefoxManifest(gepackt()));
    expect(dateien(zipFirefox)).toEqual(expect.arrayContaining(firefox.background.scripts));
  });

  it("bringt die Icons aus dem Manifest der Quellen mit", () => {
    const quelle = JSON.parse(readFileSync(new URL("../../apps/elster-helfer/manifest.json", import.meta.url), "utf8"));
    expect(gepackt().icons).toEqual(quelle.icons);
    expect(gepackt().action.default_icon).toEqual(quelle.action.default_icon);
  });
});

describe("ZIP neu packen", () => {
  const out = mkdtempSync(join(tmpdir(), "haben-erweiterung-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  // zip -r ergänzt ein vorhandenes Archiv nur; Dateien eines früheren Laufs blieben sonst im Paket
  it("ersetzt ein ZIP gleichen Namens im Ausgabeordner, statt es zu ergänzen", () => {
    const zip = join(out, "haben-fuer-mein-elster-chrome-0.3.1.zip");
    const alt = join(out, "veraltet.js");
    writeFileSync(alt, "// aus einem früheren Stand\n");
    execFileSync("zip", ["-q", "-j", zip, alt]);

    const script = fileURLToPath(new URL("./paket.ts", import.meta.url));
    execFileSync(process.execPath, [script, "v0.3.1", out], { stdio: "pipe" });

    const dateien = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
    expect(dateien).not.toContain("veraltet.js");
  }, 120_000);
});
